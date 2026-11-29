"""Durable requests, queue dispatch and attempt leases for optimization jobs."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from sqlite3 import Row

from app.schemas import PresetName, ReplanRequest, Scenario, ScheduleResult, VerificationReport

from .database import Database
from .models import IdempotencyConflictError, JobRecord, JobState, StaleAttemptError, StorageError, utc_now_iso
from .object_storage import canonical_json_str, sha256_hex
from .repositories import JobRepository


class QueueFullError(StorageError):
    pass


@dataclass(frozen=True)
class JobInput:
    scenario: Scenario
    scenario_hash: str
    replan: ReplanRequest | None


def _in_seconds(seconds: float) -> str:
    return (datetime.now(timezone.utc) + timedelta(seconds=seconds)).isoformat()


class JobWork:
    def __init__(self, database: Database, jobs: JobRepository) -> None:
        self.database = database
        self.jobs = jobs

    def submit(
        self,
        scenario: Scenario,
        preset: PresetName,
        *,
        replan: ReplanRequest | None = None,
        idempotency_key: str | None = None,
        limit: int,
        max_attempts: int,
    ) -> JobRecord:
        snapshot = canonical_json_str(scenario.model_dump(mode="json"))
        scenario_hash = sha256_hex(snapshot.encode("utf-8"))
        replan_json = canonical_json_str(replan.model_dump(mode="json")) if replan else None
        with self.database.transaction() as conn:
            existing = self.jobs.get_by_idempotency_key(idempotency_key) if idempotency_key else None
            if existing is not None:
                request = self._request(existing.job_id)
                if (
                    request is None
                    or request["scenario_hash"] != scenario_hash
                    or request["replan_json"] != replan_json
                    or existing.preset != preset
                ):
                    raise IdempotencyConflictError("This idempotency key belongs to a different request")
                return existing
            active = conn.execute(
                "SELECT count(*) FROM jobs JOIN job_requests USING (job_id) "
                "WHERE status IN ('PENDING', 'QUEUED', 'RUNNING', 'VERIFYING')"
            ).fetchone()[0]
            if active >= limit:
                raise QueueFullError("The optimization queue is full. Try again shortly.")
            job = self.jobs.create(
                scenario_id=scenario.scenario_id, preset=preset,
                idempotency_key=idempotency_key, max_attempts=max_attempts,
            )
            conn.execute(
                "INSERT INTO job_requests (job_id, scenario_json, scenario_hash, replan_json, available_at) "
                "VALUES (?, ?, ?, ?, ?)",
                (job.job_id, snapshot, scenario_hash, replan_json, utc_now_iso()),
            )
            return self.jobs.mark_queued(job.job_id)

    def _request(self, job_id: str) -> Row | None:
        return self.database.query_one("SELECT * FROM job_requests WHERE job_id = ?", (job_id,))

    def load(self, job_id: str) -> JobInput | None:
        request = self._request(job_id)
        if request is None:
            return None
        snapshot = request["scenario_json"]
        digest = request["scenario_hash"]
        if sha256_hex(snapshot.encode("utf-8")) != digest:
            raise StorageError("The stored scenario snapshot failed its integrity check")
        return JobInput(
            scenario=Scenario.model_validate_json(snapshot),
            scenario_hash=digest,
            replan=ReplanRequest.model_validate_json(request["replan_json"]) if request["replan_json"] else None,
        )

    def ready(self, *, unpublished_only: bool = False, limit: int = 1) -> list[tuple[str, int]]:
        publication_filter = ""
        parameters: tuple = (utc_now_iso(), limit)
        if unpublished_only:
            # Republish abandoned queue messages, including ones moved to the DLQ.
            publication_filter = " AND (requests.published_at IS NULL OR requests.published_at <= ?)"
            parameters = (utc_now_iso(), _in_seconds(-300), limit)
        rows = self.database.query_all(
            "SELECT jobs.job_id, jobs.attempts FROM jobs JOIN job_requests AS requests USING (job_id) "
            "WHERE jobs.status = 'QUEUED' AND requests.available_at <= ?" + publication_filter
            + " ORDER BY requests.available_at, jobs.created_at, jobs.job_id LIMIT ?",
            parameters,
        )
        return [(row["job_id"], row["attempts"]) for row in rows]

    def mark_published(self, job_id: str, attempts: int) -> None:
        with self.database.transaction() as conn:
            conn.execute(
                "UPDATE job_requests SET published_at = ? WHERE job_id = ? AND EXISTS ("
                "SELECT 1 FROM jobs WHERE jobs.job_id = job_requests.job_id AND status = 'QUEUED' AND attempts = ?)",
                (utc_now_iso(), job_id, attempts),
            )

    def claim(self, job_id: str, lease_seconds: int) -> JobRecord | None:
        with self.database.transaction() as conn:
            job = self.jobs.get(job_id)
            request = self._request(job_id)
            if job is None or job.status is not JobState.QUEUED or request is None:
                return None
            if request["available_at"] > utc_now_iso():
                return None
            claimed = self.jobs.start(job_id, expected_attempt=job.attempts)
            conn.execute(
                "UPDATE job_requests SET lease_expires_at = ? WHERE job_id = ?",
                (_in_seconds(lease_seconds), job_id),
            )
            return claimed

    def fail(
        self,
        job: JobRecord,
        code: str,
        message: str,
        *,
        retry: bool = False,
        schedule: ScheduleResult | None = None,
        report: VerificationReport | None = None,
    ) -> None:
        with self.database.transaction() as conn:
            current = self.jobs.get_required(job.job_id)
            if current.attempts != job.attempts or current.status not in (JobState.RUNNING, JobState.VERIFYING):
                raise StaleAttemptError(f"job {job.job_id!r} is no longer on active attempt {job.attempts}")
            self.jobs.fail(job.job_id, message, code=code, attempt=job.attempts)
            conn.execute(
                "UPDATE job_requests SET lease_expires_at = NULL, outcome_json = ?, verification_json = ? "
                "WHERE job_id = ?",
                (schedule.model_dump_json() if schedule else None, report.model_dump_json() if report else None, job.job_id),
            )
            if retry and job.attempts < job.max_attempts:
                self.jobs.requeue(job.job_id, expected_attempt=job.attempts)
                delay = min(30, 2 ** min(job.attempts, 5))
                conn.execute(
                    "UPDATE job_requests SET available_at = ?, published_at = NULL WHERE job_id = ?",
                    (_in_seconds(delay), job.job_id),
                )

    def recover_expired(self) -> int:
        with self.database.transaction() as conn:
            expired = conn.execute(
                "SELECT jobs.job_id FROM jobs JOIN job_requests USING (job_id) "
                "WHERE status IN ('RUNNING', 'VERIFYING') AND lease_expires_at <= ?",
                (utc_now_iso(),),
            ).fetchall()
            for row in expired:
                self.fail(
                    self.jobs.get_required(row["job_id"]), "LEASE_EXPIRED",
                    "The optimization worker did not finish its attempt.", retry=True,
                )
        return len(expired)

    def finish_without_plan(self, job: JobRecord, schedule: ScheduleResult) -> None:
        with self.database.transaction() as conn:
            self.jobs.complete(job.job_id, None, solver_status=schedule.status, attempt=job.attempts)
            conn.execute(
                "UPDATE job_requests SET outcome_json = ?, lease_expires_at = NULL WHERE job_id = ?",
                (schedule.model_dump_json(), job.job_id),
            )

    def outcome(self, job_id: str) -> ScheduleResult | None:
        request = self._request(job_id)
        if request is None or request["outcome_json"] is None:
            return None
        return ScheduleResult.model_validate_json(request["outcome_json"])

    def rejected_verification(self, job_id: str) -> VerificationReport | None:
        request = self._request(job_id)
        if request is None or request["verification_json"] is None:
            return None
        return VerificationReport.model_validate_json(request["verification_json"])
