"""Storage domain records, lifecycle rules and error types.

The job lifecycle is intentionally richer than the public frontend contract:

    PENDING -> QUEUED -> RUNNING -> VERIFYING -> COMPLETED
       |         |         |          |
       +---------+---------+----------+-------> FAILED -> QUEUED (retry)

``COMPLETED`` is absolutely terminal and immutable. ``FAILED`` is terminal for
a given attempt but may be requeued while the retry budget (``attempts <
max_attempts``) remains. Every repository transition is compare-and-set on the
expected attempt, so a stale worker can never overwrite a newer outcome.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from enum import Enum
from typing import Any

from app.schemas import (
    JobStatus,
    OptimizationJob,
    SolverStatus,
    VerificationVerdict,
)


class JobState(str, Enum):
    """Persisted job lifecycle states."""

    PENDING = "PENDING"
    QUEUED = "QUEUED"
    RUNNING = "RUNNING"
    VERIFYING = "VERIFYING"
    COMPLETED = "COMPLETED"
    FAILED = "FAILED"


# Public wire statuses are frozen in app.schemas.enums.JobStatus (frontend
# contract). Storage states map onto them; the wire contract is not changed.
_PUBLIC_STATUS: dict[JobState, JobStatus] = {
    JobState.PENDING: JobStatus.QUEUED,
    JobState.QUEUED: JobStatus.QUEUED,
    JobState.RUNNING: JobStatus.RUNNING,
    JobState.VERIFYING: JobStatus.RUNNING,
    JobState.COMPLETED: JobStatus.SUCCEEDED,
    JobState.FAILED: JobStatus.FAILED,
}


def to_public_status(state: JobState | str) -> JobStatus:
    """Map a persisted lifecycle state onto the frozen frontend ``JobStatus``."""
    return _PUBLIC_STATUS[JobState(state)]


# FAILED -> QUEUED is the guarded retry edge (attempts < max_attempts).
ALLOWED_TRANSITIONS: dict[JobState, frozenset[JobState]] = {
    JobState.PENDING: frozenset({JobState.QUEUED, JobState.FAILED}),
    JobState.QUEUED: frozenset({JobState.RUNNING, JobState.FAILED}),
    JobState.RUNNING: frozenset({JobState.VERIFYING, JobState.FAILED}),
    JobState.VERIFYING: frozenset({JobState.COMPLETED, JobState.FAILED}),
    JobState.COMPLETED: frozenset(),
    JobState.FAILED: frozenset({JobState.QUEUED}),
}

TERMINAL_STATES: frozenset[JobState] = frozenset(
    {JobState.COMPLETED, JobState.FAILED}
)
IMMUTABLE_STATES: frozenset[JobState] = frozenset({JobState.COMPLETED})


def is_valid_transition(current: JobState | str, target: JobState | str) -> bool:
    """Return whether ``current -> target`` is structurally allowed.

    The retry edge ``FAILED -> QUEUED`` is additionally budget-checked by
    :meth:`JobRepository.requeue`.
    """
    return JobState(target) in ALLOWED_TRANSITIONS[JobState(current)]


def utc_now_iso() -> str:
    """UTC timestamp used for every persisted ``created_at``/``updated_at``."""
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


@dataclass(frozen=True, slots=True)
class ScenarioRecord:
    scenario_id: str
    name: str
    dataset_kind: str | None
    schema_version: str
    content_sha256: str
    dataset_id: str | None
    created_at: str
    updated_at: str


@dataclass(frozen=True, slots=True)
class DatasetRecord:
    dataset_id: str
    kind: str
    object_key: str
    content_sha256: str
    size_bytes: int
    metadata: dict[str, Any] | None
    created_at: str


@dataclass(frozen=True, slots=True)
class JobRecord:
    job_id: str
    scenario_id: str
    preset: str
    idempotency_key: str | None
    status: JobState
    solver_status: SolverStatus | None
    plan_id: str | None
    error_code: str | None
    error_message: str | None
    attempts: int
    max_attempts: int
    created_at: str
    updated_at: str
    queued_at: str | None
    started_at: str | None
    finished_at: str | None

    @property
    def is_terminal(self) -> bool:
        return self.status in TERMINAL_STATES

    @property
    def is_completed(self) -> bool:
        return self.status is JobState.COMPLETED

    @property
    def public_status(self) -> JobStatus:
        return to_public_status(self.status)

    def to_public_job(self) -> OptimizationJob:
        """Project the record onto the frozen frontend ``Job`` contract."""
        return OptimizationJob(
            job_id=self.job_id,
            status=self.public_status,
            solver_status=self.solver_status,
            plan_id=self.plan_id,
            error=self.error_message,
        )


@dataclass(frozen=True, slots=True)
class ResultRecord:
    result_id: str
    job_id: str
    plan_id: str
    scenario_id: str
    schedule_key: str
    plan_key: str
    verification_key: str
    financial_report_key: str | None
    schedule_sha256: str
    plan_sha256: str
    verification_sha256: str
    financial_report_sha256: str | None
    verification_status: VerificationVerdict
    solver_status: SolverStatus
    financial_summary: dict[str, Any] | None
    created_at: str


# ---------------------------------------------------------------------------
# Errors
# ---------------------------------------------------------------------------


class StorageError(Exception):
    """Base class for every persistence/storage failure."""


class StorageConfigurationError(StorageError):
    """Storage is misconfigured (missing bucket, missing dependency, ...)."""


# Backwards-friendly alias for S3-specific configuration errors.
S3ConfigurationError = StorageConfigurationError


class NotFoundError(StorageError):
    """Base class for missing records/objects."""


class JobNotFoundError(NotFoundError):
    pass


class ScenarioNotFoundError(NotFoundError):
    pass


class DatasetNotFoundError(NotFoundError):
    pass


class ResultNotFoundError(NotFoundError):
    pass


class ObjectNotFoundError(NotFoundError):
    pass


class UnsafeKeyError(StorageError):
    """An object key would escape the storage root or is not portable."""


class PresignNotSupportedError(StorageError):
    """The storage adapter cannot issue presigned URLs (local filesystem)."""


class InvalidTransitionError(StorageError):
    """The requested lifecycle transition is not allowed from the current state."""


class StaleAttemptError(StorageError):
    """A worker from an older attempt tried to mutate a newer job state."""


class ConflictError(StorageError):
    """A unique/immutable constraint would be violated."""


class JobConflictError(ConflictError):
    pass


class ScenarioConflictError(ConflictError):
    """A scenario id was reused with different content (scenarios are immutable)."""


class DatasetConflictError(ConflictError):
    """A dataset id was reused with different content (datasets are immutable)."""


class IdempotencyConflictError(ConflictError):
    """The same idempotency key was reused for a different submission."""


class ResultConflictError(ConflictError):
    """A second, different result was produced for the same job."""


class ResultConsistencyError(StorageError):
    """Result documents disagree with each other or with the persisted job."""
