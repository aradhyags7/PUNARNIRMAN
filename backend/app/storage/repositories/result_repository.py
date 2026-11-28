"""Result persistence: object documents + SQLite references.

A result is a set of immutable documents produced for one job:

- raw optimizer ``ScheduleResult``
- canonical ``PlanResult``
- independent ``VerificationReport``
- optional financial breakdown/report

The documents are written to object storage under deterministic
``results/{job_id}/{plan_id}/...`` keys; SQLite stores only the keys, SHA-256
digests, verification status, solver status and the small financial summary.

Idempotency: a job has at most one result (``UNIQUE(job_id)``). Re-saving the
same documents returns the existing record; a different plan/schedule for the
same job raises :class:`ResultConflictError`. Because keys are scoped by
``plan_id``, a conflicting retry cannot overwrite the accepted result's
objects.
"""

from __future__ import annotations

import json
import sqlite3
import uuid
from dataclasses import asdict, is_dataclass
from typing import Any, Mapping, TypeVar

from app.schemas import (
    PlanResult,
    ScheduleResult,
    SolverStatus,
    VerificationReport,
    VerificationVerdict,
)

from ..database import Database
from ..models import (
    InvalidTransitionError,
    JobState,
    ResultConflictError,
    ResultConsistencyError,
    ResultNotFoundError,
    ResultRecord,
    StaleAttemptError,
    StorageError,
    utc_now_iso,
)
from ..object_storage import (
    ObjectStorage,
    canonical_json_bytes,
    canonical_json_str,
    financial_report_object_key,
    plan_object_key,
    schedule_object_key,
    sha256_hex,
    verification_object_key,
)
from .job_repository import JobRepository

_T = TypeVar("_T")


class ResultRepository:
    """Persist and load immutable job results."""

    def __init__(self, database: Database, object_storage: ObjectStorage) -> None:
        self._db = database
        self._storage = object_storage
        self._jobs = JobRepository(database)
        database.ensure_initialized()

    # -- write ------------------------------------------------------------

    def save_result(
        self,
        *,
        job_id: str,
        plan: PlanResult | Mapping[str, Any] | Any,
        schedule: ScheduleResult | Mapping[str, Any] | Any,
        verification: VerificationReport | Mapping[str, Any] | Any,
        financial_report: Any | None = None,
        attempt: int | None = None,
    ) -> tuple[ResultRecord, bool]:
        """Persist a result idempotently, finalizing the job atomically when attempt is supplied."""
        plan_model = self._coerce(PlanResult, plan)
        schedule_model = self._coerce(ScheduleResult, schedule)
        verification_model = self._coerce(VerificationReport, verification)
        if attempt is not None and not verification_model.verified:
            raise ResultConsistencyError("Only independently accepted results can complete a job with a plan")
        self._validate_consistency(
            job_id=job_id,
            plan=plan_model,
            schedule=schedule_model,
            verification=verification_model,
            financial_report=financial_report,
        )

        plan_bytes = canonical_json_bytes(plan_model.model_dump(mode="json"))
        schedule_bytes = canonical_json_bytes(
            schedule_model.model_dump(mode="json")
        )
        verification_bytes = canonical_json_bytes(
            verification_model.model_dump(mode="json")
        )
        financial_bytes = (
            canonical_json_bytes(self._to_jsonable(financial_report))
            if financial_report is not None
            else None
        )

        plan_digest = sha256_hex(plan_bytes)
        schedule_digest = sha256_hex(schedule_bytes)
        verification_digest = sha256_hex(verification_bytes)
        financial_digest = (
            sha256_hex(financial_bytes) if financial_bytes is not None else None
        )

        plan_key = plan_object_key(job_id, plan_model.plan_id)
        schedule_key = schedule_object_key(job_id, plan_model.plan_id)
        verification_key = verification_object_key(job_id, plan_model.plan_id)
        financial_key = (
            financial_report_object_key(job_id, plan_model.plan_id)
            if financial_bytes is not None
            else None
        )

        # Fast idempotent path: never rewrite objects for an accepted result.
        # Checked before job state so a redelivery after a terminal job state
        # still returns the already-persisted, identical result.
        existing = self.get(job_id)
        if existing is not None:
            return self._existing_or_conflict(
                existing,
                plan_id=plan_model.plan_id,
                plan_digest=plan_digest,
                schedule_digest=schedule_digest,
                verification_digest=verification_digest,
                financial_digest=financial_digest,
            )

        job = self._jobs.get_required(job_id)
        if attempt is not None and (job.attempts != attempt or job.status is not JobState.VERIFYING):
            raise StaleAttemptError(f"job {job_id!r} is no longer verifying attempt {attempt}")
        if job.status not in (JobState.VERIFYING, JobState.COMPLETED):
            raise InvalidTransitionError(
                f"results can only be saved while a job is VERIFYING or "
                f"COMPLETED (job {job_id!r} is {job.status.value})"
            )
        if job.status is JobState.COMPLETED and job.plan_id != plan_model.plan_id:
            raise ResultConflictError(
                f"job {job_id!r} is completed with plan {job.plan_id!r}, "
                f"not {plan_model.plan_id!r}"
            )

        # Deterministic, plan-scoped keys: a conflicting retry writes elsewhere.
        self._storage.put(
            plan_key,
            plan_bytes,
            content_type="application/json",
            metadata={
                "document": "plan",
                "schema_version": plan_model.schema_version,
            },
        )
        self._storage.put(
            schedule_key,
            schedule_bytes,
            content_type="application/json",
            metadata={"document": "schedule"},
        )
        self._storage.put(
            verification_key,
            verification_bytes,
            content_type="application/json",
            metadata={"document": "verification"},
        )
        if financial_bytes is not None and financial_key is not None:
            self._storage.put(
                financial_key,
                financial_bytes,
                content_type="application/json",
                metadata={"document": "financial_report"},
            )

        summary_model = (
            verification_model.financial_summary or plan_model.metrics
        )
        summary_json = canonical_json_str(
            summary_model.model_dump(mode="json")
        )
        now = utc_now_iso()
        result_id = f"res_{uuid.uuid4().hex}"

        try:
            with self._db.transaction() as conn:
                if attempt is not None:
                    current = self._jobs.get_required(job_id)
                    if current.attempts != attempt or current.status is not JobState.VERIFYING:
                        raise StaleAttemptError(f"job {job_id!r} is no longer verifying attempt {attempt}")
                row = conn.execute(
                    "SELECT * FROM results WHERE job_id = ?", (job_id,)
                ).fetchone()
                if row is not None:
                    return self._existing_or_conflict(
                        self._row_to_record(row),
                        plan_id=plan_model.plan_id,
                        plan_digest=plan_digest,
                        schedule_digest=schedule_digest,
                        verification_digest=verification_digest,
                        financial_digest=financial_digest,
                    )
                conn.execute(
                    """
                    INSERT INTO results (
                        result_id, job_id, plan_id, scenario_id,
                        schedule_key, plan_key, verification_key,
                        financial_report_key,
                        schedule_sha256, plan_sha256, verification_sha256,
                        financial_report_sha256,
                        verification_status, solver_status,
                        financial_summary_json, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        result_id,
                        job_id,
                        plan_model.plan_id,
                        plan_model.scenario_id,
                        schedule_key,
                        plan_key,
                        verification_key,
                        financial_key,
                        schedule_digest,
                        plan_digest,
                        verification_digest,
                        financial_digest,
                        verification_model.verdict.value,
                        plan_model.solver_status.value,
                        summary_json,
                        now,
                    ),
                )
                if attempt is not None:
                    self._jobs.complete(
                        job_id, plan_model.plan_id, solver_status=plan_model.solver_status, attempt=attempt
                    )
                    conn.execute("UPDATE job_requests SET lease_expires_at = NULL WHERE job_id = ?", (job_id,))
        except sqlite3.IntegrityError as exc:
            existing = self.get(job_id)
            if existing is not None:
                return self._existing_or_conflict(
                    existing,
                    plan_id=plan_model.plan_id,
                    plan_digest=plan_digest,
                    schedule_digest=schedule_digest,
                    verification_digest=verification_digest,
                    financial_digest=financial_digest,
                )
            raise ResultConflictError(
                f"could not persist result for job {job_id!r}: {exc}"
            ) from exc

        return self.get_required(job_id), True

    # -- reads ------------------------------------------------------------

    def get(self, job_id: str) -> ResultRecord | None:
        row = self._db.query_one(
            "SELECT * FROM results WHERE job_id = ?", (job_id,)
        )
        return self._row_to_record(row) if row is not None else None

    def get_required(self, job_id: str) -> ResultRecord:
        record = self.get(job_id)
        if record is None:
            raise ResultNotFoundError(f"result not found for job: {job_id}")
        return record

    def get_by_plan_id(self, plan_id: str) -> ResultRecord | None:
        row = self._db.query_one(
            "SELECT * FROM results WHERE plan_id = ?", (plan_id,)
        )
        return self._row_to_record(row) if row is not None else None

    def list_for_scenario(
        self, scenario_id: str, *, limit: int = 100, offset: int = 0
    ) -> list[ResultRecord]:
        limit = self._validate_limit(limit)
        if offset < 0:
            raise ValueError("offset must be >= 0")
        rows = self._db.query_all(
            "SELECT * FROM results WHERE scenario_id = ? "
            "ORDER BY created_at DESC, result_id DESC LIMIT ? OFFSET ?",
            (scenario_id, limit, offset),
        )
        return [self._row_to_record(row) for row in rows]

    def count_for_scenario(self, scenario_id: str) -> int:
        return int(
            self._db.scalar(
                "SELECT COUNT(*) FROM results WHERE scenario_id = ?",
                (scenario_id,),
            )
            or 0
        )

    def load_plan(self, job_id: str) -> PlanResult:
        record = self.get_required(job_id)
        return PlanResult.model_validate(self._storage.get_json(record.plan_key))

    def load_schedule(self, job_id: str) -> ScheduleResult:
        record = self.get_required(job_id)
        return ScheduleResult.model_validate(
            self._storage.get_json(record.schedule_key)
        )

    def load_verification(self, job_id: str) -> VerificationReport:
        record = self.get_required(job_id)
        return VerificationReport.model_validate(
            self._storage.get_json(record.verification_key)
        )

    def load_financial_report(self, job_id: str) -> dict[str, Any] | None:
        record = self.get_required(job_id)
        if record.financial_report_key is None:
            return None
        payload = self._storage.get_json(record.financial_report_key)
        if not isinstance(payload, dict):
            raise StorageError(
                f"financial report for job {job_id!r} is not a JSON object"
            )
        return payload

    # -- internals --------------------------------------------------------

    def _validate_consistency(
        self,
        *,
        job_id: str,
        plan: PlanResult,
        schedule: ScheduleResult,
        verification: VerificationReport,
        financial_report: Any | None,
    ) -> None:
        if plan.job_id != job_id:
            raise ResultConsistencyError(
                f"plan.job_id {plan.job_id!r} does not match job {job_id!r}"
            )
        if schedule.scenario_id != plan.scenario_id:
            raise ResultConsistencyError(
                f"schedule.scenario_id {schedule.scenario_id!r} does not match "
                f"plan.scenario_id {plan.scenario_id!r}"
            )
        if verification.scenario_id != plan.scenario_id:
            raise ResultConsistencyError(
                f"verification.scenario_id {verification.scenario_id!r} does "
                f"not match plan.scenario_id {plan.scenario_id!r}"
            )
        if verification.plan_id != plan.plan_id:
            raise ResultConsistencyError(
                f"verification.plan_id {verification.plan_id!r} does not match "
                f"plan.plan_id {plan.plan_id!r}"
            )
        if schedule.status != plan.solver_status:
            raise ResultConsistencyError(
                f"schedule.status {schedule.status.value} does not match "
                f"plan.solver_status {plan.solver_status.value}"
            )
        if schedule.schedule != plan.schedule:
            raise ResultConsistencyError(
                "schedule items do not match the plan schedule"
            )
        if financial_report is not None:
            report_scenario = (
                financial_report.get("scenario_id")
                if isinstance(financial_report, Mapping)
                else getattr(financial_report, "scenario_id", None)
            )
            if report_scenario is not None and report_scenario != plan.scenario_id:
                raise ResultConsistencyError(
                    f"financial report scenario {report_scenario!r} does not "
                    f"match plan scenario {plan.scenario_id!r}"
                )

    def _existing_or_conflict(
        self,
        record: ResultRecord,
        *,
        plan_id: str,
        plan_digest: str,
        schedule_digest: str,
        verification_digest: str,
        financial_digest: str | None,
    ) -> tuple[ResultRecord, bool]:
        identical = (
            record.plan_id == plan_id
            and record.plan_sha256 == plan_digest
            and record.schedule_sha256 == schedule_digest
            and record.verification_sha256 == verification_digest
            and record.financial_report_sha256 == financial_digest
        )
        if not identical:
            raise ResultConflictError(
                f"job {record.job_id!r} already has a different persisted "
                f"result (plan {record.plan_id!r}); results are immutable"
            )
        return record, False

    @staticmethod
    def _row_to_record(row: sqlite3.Row) -> ResultRecord:
        summary_json = row["financial_summary_json"]
        summary = json.loads(summary_json) if summary_json else None
        return ResultRecord(
            result_id=row["result_id"],
            job_id=row["job_id"],
            plan_id=row["plan_id"],
            scenario_id=row["scenario_id"],
            schedule_key=row["schedule_key"],
            plan_key=row["plan_key"],
            verification_key=row["verification_key"],
            financial_report_key=row["financial_report_key"],
            schedule_sha256=row["schedule_sha256"],
            plan_sha256=row["plan_sha256"],
            verification_sha256=row["verification_sha256"],
            financial_report_sha256=row["financial_report_sha256"],
            verification_status=VerificationVerdict(row["verification_status"]),
            solver_status=SolverStatus(row["solver_status"]),
            financial_summary=summary,
            created_at=row["created_at"],
        )

    @staticmethod
    def _coerce(model_cls: type[_T], value: Any) -> _T:
        if isinstance(value, model_cls):
            return value
        if hasattr(value, "model_dump"):
            return model_cls.model_validate(value.model_dump())
        return model_cls.model_validate(value)

    @staticmethod
    def _to_jsonable(value: Any) -> Any:
        if hasattr(value, "model_dump"):
            return value.model_dump(mode="json")
        if is_dataclass(value) and not isinstance(value, type):
            return asdict(value)
        if isinstance(value, Mapping):
            return dict(value)
        raise TypeError(
            "financial_report must be a Pydantic model, dataclass or mapping"
        )

    @staticmethod
    def _validate_limit(limit: int) -> int:
        if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 1000:
            raise ValueError("limit must be an integer between 1 and 1000")
        return limit


__all__ = ["ResultRepository"]
