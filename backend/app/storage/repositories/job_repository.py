"""Job persistence and the guarded lifecycle state machine.

Every mutation is a compare-and-set inside ``BEGIN IMMEDIATE``:
``UPDATE ... WHERE job_id = ? AND status = ? AND attempts = ?``. If a worker
from an older attempt tries to complete/fail a job that has moved on, the
update affects zero rows and raises :class:`StaleAttemptError` — a completed
job can never be overwritten by a late failure.

Idempotent submission is protected by a database ``UNIQUE`` constraint on
``idempotency_key``: two concurrent submissions cannot create two jobs, and
reusing a key for a different scenario/preset is rejected explicitly.
"""

from __future__ import annotations

import sqlite3
import uuid
from typing import Any

from app.schemas import SolverStatus

from ..database import Database
from ..models import (
    ALLOWED_TRANSITIONS,
    IdempotencyConflictError,
    InvalidTransitionError,
    JobConflictError,
    JobNotFoundError,
    JobRecord,
    JobState,
    ScenarioNotFoundError,
    StaleAttemptError,
    utc_now_iso,
)

_PRESETS = frozenset({"economic", "accelerated", "balanced"})
_FAILABLE_STATES = frozenset(
    {JobState.PENDING, JobState.QUEUED, JobState.RUNNING, JobState.VERIFYING}
)


class JobRepository:
    """Create jobs and apply guarded lifecycle transitions."""

    def __init__(self, database: Database) -> None:
        self._db = database
        database.ensure_initialized()

    # -- creation ---------------------------------------------------------

    def create(
        self,
        *,
        scenario_id: str,
        preset: str = "balanced",
        job_id: str | None = None,
        idempotency_key: str | None = None,
        max_attempts: int = 3,
    ) -> JobRecord:
        return self.create_or_get(
            scenario_id=scenario_id,
            preset=preset,
            job_id=job_id,
            idempotency_key=idempotency_key,
            max_attempts=max_attempts,
        )[0]

    def create_or_get(
        self,
        *,
        scenario_id: str,
        preset: str = "balanced",
        job_id: str | None = None,
        idempotency_key: str | None = None,
        max_attempts: int = 3,
    ) -> tuple[JobRecord, bool]:
        """Create a PENDING job or return the existing job for this key.

        Returns ``(record, created)``. Reusing an idempotency key with a
        different scenario, preset or explicit job id raises
        :class:`IdempotencyConflictError`.
        """
        scenario_id = self._require_text(scenario_id, "scenario_id")
        preset = self._validate_preset(preset)
        explicit_job_id = (
            self._require_text(job_id, "job_id") if job_id is not None else None
        )
        if idempotency_key is not None:
            idempotency_key = self._require_text(idempotency_key, "idempotency_key")
        if (
            not isinstance(max_attempts, int)
            or isinstance(max_attempts, bool)
            or max_attempts < 1
        ):
            raise ValueError("max_attempts must be a positive integer")

        now = utc_now_iso()
        with self._db.transaction() as conn:
            if conn.execute(
                "SELECT 1 FROM scenarios WHERE scenario_id = ?", (scenario_id,)
            ).fetchone() is None:
                raise ScenarioNotFoundError(f"scenario not found: {scenario_id}")

            if idempotency_key is not None:
                row = conn.execute(
                    "SELECT * FROM jobs WHERE idempotency_key = ?",
                    (idempotency_key,),
                ).fetchone()
                if row is not None:
                    return (
                        self._resolve_idempotent(
                            row, scenario_id, preset, explicit_job_id
                        ),
                        False,
                    )

            new_job_id = explicit_job_id or f"job_{uuid.uuid4().hex}"
            try:
                conn.execute(
                    """
                    INSERT INTO jobs (
                        job_id, scenario_id, preset, idempotency_key, status,
                        attempts, max_attempts, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, 'PENDING', 0, ?, ?, ?)
                    """,
                    (
                        new_job_id,
                        scenario_id,
                        preset,
                        idempotency_key,
                        max_attempts,
                        now,
                        now,
                    ),
                )
            except sqlite3.IntegrityError as exc:
                if idempotency_key is not None:
                    row = conn.execute(
                        "SELECT * FROM jobs WHERE idempotency_key = ?",
                        (idempotency_key,),
                    ).fetchone()
                    if row is not None:
                        return (
                            self._resolve_idempotent(
                                row, scenario_id, preset, explicit_job_id
                            ),
                            False,
                        )
                if "jobs.job_id" in str(exc):
                    raise JobConflictError(
                        f"job id already exists: {new_job_id}"
                    ) from exc
                raise

        return self.get_required(new_job_id), True

    # -- reads ------------------------------------------------------------

    def get(self, job_id: str) -> JobRecord | None:
        row = self._db.query_one(
            "SELECT * FROM jobs WHERE job_id = ?", (job_id,)
        )
        return self._row_to_record(row) if row is not None else None

    def get_required(self, job_id: str) -> JobRecord:
        record = self.get(job_id)
        if record is None:
            raise JobNotFoundError(f"job not found: {job_id}")
        return record

    def get_by_idempotency_key(self, idempotency_key: str) -> JobRecord | None:
        row = self._db.query_one(
            "SELECT * FROM jobs WHERE idempotency_key = ?", (idempotency_key,)
        )
        return self._row_to_record(row) if row is not None else None

    def list(
        self,
        *,
        status: JobState | str | None = None,
        scenario_id: str | None = None,
        limit: int = 100,
        offset: int = 0,
    ) -> list[JobRecord]:
        limit = self._validate_limit(limit)
        if offset < 0:
            raise ValueError("offset must be >= 0")
        clauses: list[str] = []
        params: list[Any] = []
        if status is not None:
            clauses.append("status = ?")
            params.append(JobState(status).value)
        if scenario_id is not None:
            clauses.append("scenario_id = ?")
            params.append(scenario_id)
        where = f" WHERE {' AND '.join(clauses)}" if clauses else ""
        params.extend([limit, offset])
        rows = self._db.query_all(
            f"SELECT * FROM jobs{where} "
            "ORDER BY created_at DESC, job_id DESC LIMIT ? OFFSET ?",
            params,
        )
        return [self._row_to_record(row) for row in rows]

    def count(
        self,
        *,
        status: JobState | str | None = None,
        scenario_id: str | None = None,
    ) -> int:
        clauses: list[str] = []
        params: list[Any] = []
        if status is not None:
            clauses.append("status = ?")
            params.append(JobState(status).value)
        if scenario_id is not None:
            clauses.append("scenario_id = ?")
            params.append(scenario_id)
        where = f" WHERE {' AND '.join(clauses)}" if clauses else ""
        return int(
            self._db.scalar(f"SELECT COUNT(*) FROM jobs{where}", params) or 0
        )

    # -- transitions ------------------------------------------------------

    def mark_queued(self, job_id: str) -> JobRecord:
        """PENDING -> QUEUED. Repeating on an already-queued job is a no-op."""
        with self._db.transaction() as conn:
            row = self._require_row(conn, job_id)
            current = JobState(row["status"])
            if current is JobState.QUEUED:
                return self._row_to_record(row)
            if current is not JobState.PENDING:
                raise self._invalid(job_id, current, JobState.QUEUED)

            now = utc_now_iso()
            cursor = conn.execute(
                "UPDATE jobs SET status = 'QUEUED', queued_at = ?, updated_at = ? "
                "WHERE job_id = ? AND status = 'PENDING'",
                (now, now, job_id),
            )
            if cursor.rowcount != 1:  # pragma: no cover - lock-protected
                raise InvalidTransitionError(
                    f"job {job_id!r} changed state while being queued"
                )
        return self.get_required(job_id)

    def start(self, job_id: str, *, expected_attempt: int | None = None) -> JobRecord:
        """QUEUED -> RUNNING; increments and returns the new attempt number."""
        self._validate_attempt(expected_attempt)
        with self._db.transaction() as conn:
            row = self._require_row(conn, job_id)
            current = JobState(row["status"])
            if current is not JobState.QUEUED:
                raise self._invalid(job_id, current, JobState.RUNNING)
            if row["attempts"] >= row["max_attempts"]:
                raise InvalidTransitionError(
                    f"job {job_id!r} exhausted its retry budget "
                    f"({row['attempts']}/{row['max_attempts']})"
                )
            self._guard_attempt(job_id, row["attempts"], expected_attempt)

            now = utc_now_iso()
            new_attempt = int(row["attempts"]) + 1
            cursor = conn.execute(
                """
                UPDATE jobs
                   SET status = 'RUNNING',
                       attempts = ?,
                       started_at = COALESCE(started_at, ?),
                       updated_at = ?
                 WHERE job_id = ? AND status = 'QUEUED' AND attempts = ?
                """,
                (new_attempt, now, now, job_id, row["attempts"]),
            )
            if cursor.rowcount != 1:  # pragma: no cover - lock-protected
                raise StaleAttemptError(
                    f"job {job_id!r} was claimed by another worker"
                )
        return self.get_required(job_id)

    def begin_verification(
        self, job_id: str, *, attempt: int | None = None
    ) -> JobRecord:
        """RUNNING -> VERIFYING."""
        self._validate_attempt(attempt)
        with self._db.transaction() as conn:
            row = self._require_row(conn, job_id)
            current = JobState(row["status"])
            if current is not JobState.RUNNING:
                raise self._invalid(job_id, current, JobState.VERIFYING)
            self._guard_attempt(job_id, row["attempts"], attempt)

            cursor = conn.execute(
                "UPDATE jobs SET status = 'VERIFYING', updated_at = ? "
                "WHERE job_id = ? AND status = 'RUNNING' AND attempts = ?",
                (utc_now_iso(), job_id, row["attempts"]),
            )
            if cursor.rowcount != 1:  # pragma: no cover - lock-protected
                raise StaleAttemptError(
                    f"job {job_id!r} changed state before verification"
                )
        return self.get_required(job_id)

    def complete(
        self,
        job_id: str,
        plan_id: str | None,
        *,
        solver_status: SolverStatus | str,
        attempt: int | None = None,
    ) -> JobRecord:
        """VERIFYING -> COMPLETED with the immutable plan reference.

        Repeating the exact same completion is idempotent; completing a job
        with a different plan is rejected because COMPLETED is immutable.
        """
        try:
            solver = (
                solver_status
                if isinstance(solver_status, SolverStatus)
                else SolverStatus(solver_status)
            )
        except ValueError as exc:
            raise ValueError(f"invalid solver_status: {solver_status!r}") from exc
        if plan_id is None:
            if solver not in (SolverStatus.INFEASIBLE, SolverStatus.UNKNOWN):
                raise ValueError("Only an inconclusive or infeasible solve can complete without a plan")
        else:
            plan_id = self._require_text(plan_id, "plan_id")
        self._validate_attempt(attempt)

        with self._db.transaction() as conn:
            row = self._require_row(conn, job_id)
            current = JobState(row["status"])
            if current is JobState.COMPLETED:
                if row["plan_id"] == plan_id and row["solver_status"] == solver.value:
                    return self._row_to_record(row)
                raise InvalidTransitionError(
                    f"job {job_id!r} is already completed with plan "
                    f"{row['plan_id']!r}; completed jobs are immutable"
                )
            self._guard_attempt(job_id, row["attempts"], attempt)
            if current is not JobState.VERIFYING:
                raise self._invalid(job_id, current, JobState.COMPLETED)

            now = utc_now_iso()
            cursor = conn.execute(
                """
                UPDATE jobs
                   SET status = 'COMPLETED',
                       plan_id = ?,
                       solver_status = ?,
                       error_code = NULL,
                       error_message = NULL,
                       finished_at = ?,
                       updated_at = ?
                 WHERE job_id = ? AND status = 'VERIFYING' AND attempts = ?
                """,
                (plan_id, solver.value, now, now, job_id, row["attempts"]),
            )
            if cursor.rowcount != 1:  # pragma: no cover - lock-protected
                raise StaleAttemptError(
                    f"job {job_id!r} changed state before completion"
                )
        return self.get_required(job_id)

    def fail(
        self,
        job_id: str,
        message: str,
        *,
        code: str | None = None,
        attempt: int | None = None,
    ) -> JobRecord:
        """Move an unfinished job to FAILED.

        A late failure from an older attempt cannot touch a COMPLETED job.
        """
        message = self._require_text(message, "message")
        if code is not None:
            code = self._require_text(code, "code")
        self._validate_attempt(attempt)

        with self._db.transaction() as conn:
            row = self._require_row(conn, job_id)
            current = JobState(row["status"])
            if current is JobState.COMPLETED:
                raise InvalidTransitionError(
                    f"cannot fail completed job {job_id!r}; completed jobs are immutable"
                )
            if current is JobState.FAILED:
                if row["error_message"] == message and row["error_code"] == code:
                    return self._row_to_record(row)
                raise InvalidTransitionError(
                    f"job {job_id!r} is already failed with a different error"
                )
            if current not in _FAILABLE_STATES:
                raise self._invalid(job_id, current, JobState.FAILED)
            self._guard_attempt(job_id, row["attempts"], attempt)

            now = utc_now_iso()
            cursor = conn.execute(
                """
                UPDATE jobs
                   SET status = 'FAILED',
                       error_code = ?,
                       error_message = ?,
                       finished_at = ?,
                       updated_at = ?
                 WHERE job_id = ? AND status = ? AND attempts = ?
                """,
                (code, message, now, now, job_id, current.value, row["attempts"]),
            )
            if cursor.rowcount != 1:  # pragma: no cover - lock-protected
                raise StaleAttemptError(
                    f"job {job_id!r} changed state before failure was recorded"
                )
        return self.get_required(job_id)

    def requeue(
        self, job_id: str, *, expected_attempt: int | None = None
    ) -> JobRecord:
        """FAILED -> QUEUED while the retry budget remains."""
        self._validate_attempt(expected_attempt)
        with self._db.transaction() as conn:
            row = self._require_row(conn, job_id)
            current = JobState(row["status"])
            if current is not JobState.FAILED:
                raise self._invalid(job_id, current, JobState.QUEUED)
            if row["attempts"] >= row["max_attempts"]:
                raise InvalidTransitionError(
                    f"job {job_id!r} exhausted its retry budget "
                    f"({row['attempts']}/{row['max_attempts']})"
                )
            self._guard_attempt(job_id, row["attempts"], expected_attempt)

            now = utc_now_iso()
            cursor = conn.execute(
                """
                UPDATE jobs
                   SET status = 'QUEUED',
                       error_code = NULL,
                       error_message = NULL,
                       finished_at = NULL,
                       queued_at = ?,
                       updated_at = ?
                 WHERE job_id = ? AND status = 'FAILED' AND attempts = ?
                """,
                (now, now, job_id, row["attempts"]),
            )
            if cursor.rowcount != 1:  # pragma: no cover - lock-protected
                raise StaleAttemptError(
                    f"job {job_id!r} changed state before requeue"
                )
        return self.get_required(job_id)

    # -- internals --------------------------------------------------------

    @staticmethod
    def _require_row(conn: sqlite3.Connection, job_id: str) -> sqlite3.Row:
        row = conn.execute(
            "SELECT * FROM jobs WHERE job_id = ?", (job_id,)
        ).fetchone()
        if row is None:
            raise JobNotFoundError(f"job not found: {job_id}")
        return row

    def _resolve_idempotent(
        self,
        row: sqlite3.Row,
        scenario_id: str,
        preset: str,
        explicit_job_id: str | None,
    ) -> JobRecord:
        record = self._row_to_record(row)
        if record.scenario_id != scenario_id or record.preset != preset:
            raise IdempotencyConflictError(
                f"idempotency key {record.idempotency_key!r} belongs to a "
                "different scenario or preset"
            )
        if explicit_job_id is not None and record.job_id != explicit_job_id:
            raise IdempotencyConflictError(
                f"idempotency key {record.idempotency_key!r} belongs to job "
                f"{record.job_id!r}, not {explicit_job_id!r}"
            )
        return record

    @staticmethod
    def _row_to_record(row: sqlite3.Row) -> JobRecord:
        return JobRecord(
            job_id=row["job_id"],
            scenario_id=row["scenario_id"],
            preset=row["preset"],
            idempotency_key=row["idempotency_key"],
            status=JobState(row["status"]),
            solver_status=(
                SolverStatus(row["solver_status"])
                if row["solver_status"] is not None
                else None
            ),
            plan_id=row["plan_id"],
            error_code=row["error_code"],
            error_message=row["error_message"],
            attempts=row["attempts"],
            max_attempts=row["max_attempts"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            queued_at=row["queued_at"],
            started_at=row["started_at"],
            finished_at=row["finished_at"],
        )

    @staticmethod
    def _invalid(job_id: str, current: JobState, target: JobState) -> Exception:
        allowed = sorted(
            state.value for state in ALLOWED_TRANSITIONS[current]
        ) or ["none"]
        return InvalidTransitionError(
            f"cannot transition job {job_id!r} from {current.value} to "
            f"{target.value}; allowed: {', '.join(allowed)}"
        )

    @staticmethod
    def _guard_attempt(
        job_id: str, actual_attempt: int, expected_attempt: int | None
    ) -> None:
        if expected_attempt is not None and actual_attempt != expected_attempt:
            raise StaleAttemptError(
                f"job {job_id!r} is on attempt {actual_attempt}, not "
                f"{expected_attempt}; refusing stale update"
            )

    @staticmethod
    def _validate_attempt(attempt: int | None) -> None:
        if attempt is None:
            return
        if not isinstance(attempt, int) or isinstance(attempt, bool) or attempt < 0:
            raise ValueError("attempt must be a non-negative integer")

    @staticmethod
    def _require_text(value: Any, field: str) -> str:
        if not isinstance(value, str) or not value.strip():
            raise ValueError(f"{field} must be a non-empty string")
        return value

    @staticmethod
    def _validate_preset(preset: str) -> str:
        if preset not in _PRESETS:
            raise ValueError(
                f"preset must be one of {sorted(_PRESETS)}, got {preset!r}"
            )
        return preset

    @staticmethod
    def _validate_limit(limit: int) -> int:
        if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 1000:
            raise ValueError("limit must be an integer between 1 and 1000")
        return limit
