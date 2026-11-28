"""Persistence layer for PUNARNIRMAN.

Layout
------
- ``database.py``       SQLite connection, schema migration, explicit transactions.
- ``models.py``         domain records, job lifecycle, error types.
- ``object_storage.py`` adapter interface, stable keys, local/S3 implementations.
- ``local_storage.py``  local filesystem adapter (development, tests, CI).
- ``s3_storage.py``     private-bucket S3 adapter (IAM roles, presigned URLs).
- ``repositories/``     scenario, job and result repositories.
- ``job_work.py``       immutable job inputs, queue dispatch and attempt leases.

Lifecycle note
--------------
The persisted lifecycle is ``PENDING -> QUEUED -> RUNNING -> VERIFYING ->
COMPLETED`` (or ``FAILED``), which is richer than the frozen frontend
``JobStatus`` enum (``QUEUED/RUNNING/SUCCEEDED/FAILED``). The wire contract is
NOT changed here; ``JobRecord.to_public_job()`` maps the internal state onto
the existing enum (``PENDING -> QUEUED``, ``VERIFYING -> RUNNING``,
``COMPLETED -> SUCCEEDED``).
"""

from .database import SCHEMA_VERSION, Database
from .local_storage import LocalObjectStorage, LocalStorage
from .models import (
    ALLOWED_TRANSITIONS,
    IMMUTABLE_STATES,
    TERMINAL_STATES,
    DatasetConflictError,
    DatasetNotFoundError,
    DatasetRecord,
    IdempotencyConflictError,
    InvalidTransitionError,
    JobConflictError,
    JobNotFoundError,
    JobRecord,
    JobState,
    NotFoundError,
    ObjectNotFoundError,
    PresignNotSupportedError,
    ResultConflictError,
    ResultConsistencyError,
    ResultNotFoundError,
    ResultRecord,
    S3ConfigurationError,
    ScenarioConflictError,
    ScenarioNotFoundError,
    ScenarioRecord,
    StaleAttemptError,
    StorageConfigurationError,
    StorageError,
    UnsafeKeyError,
    is_valid_transition,
    to_public_status,
    utc_now_iso,
)
from .object_storage import (
    ObjectStorage,
    StoredObject,
    canonical_json_bytes,
    canonical_json_str,
    dataset_object_key,
    financial_report_object_key,
    normalize_key,
    plan_object_key,
    safe_key_segment,
    scenario_asset_key,
    scenario_object_key,
    schedule_object_key,
    sha256_hex,
    verification_object_key,
)
from .repositories import JobRepository, ResultRepository, ScenarioRepository
from .s3_storage import S3ObjectStorage, S3Storage

__all__ = [
    # database
    "Database",
    "SCHEMA_VERSION",
    "utc_now_iso",
    # models / lifecycle
    "JobState",
    "ALLOWED_TRANSITIONS",
    "TERMINAL_STATES",
    "IMMUTABLE_STATES",
    "is_valid_transition",
    "to_public_status",
    "ScenarioRecord",
    "DatasetRecord",
    "JobRecord",
    "ResultRecord",
    # errors
    "StorageError",
    "StorageConfigurationError",
    "S3ConfigurationError",
    "NotFoundError",
    "JobNotFoundError",
    "ScenarioNotFoundError",
    "DatasetNotFoundError",
    "ResultNotFoundError",
    "ObjectNotFoundError",
    "UnsafeKeyError",
    "PresignNotSupportedError",
    "InvalidTransitionError",
    "StaleAttemptError",
    "JobConflictError",
    "ScenarioConflictError",
    "DatasetConflictError",
    "IdempotencyConflictError",
    "ResultConflictError",
    "ResultConsistencyError",
    # object storage
    "ObjectStorage",
    "StoredObject",
    "LocalObjectStorage",
    "LocalStorage",
    "S3ObjectStorage",
    "S3Storage",
    "canonical_json_bytes",
    "canonical_json_str",
    "sha256_hex",
    "normalize_key",
    "safe_key_segment",
    "scenario_object_key",
    "scenario_asset_key",
    "dataset_object_key",
    "schedule_object_key",
    "plan_object_key",
    "verification_object_key",
    "financial_report_object_key",
    # repositories
    "ScenarioRepository",
    "JobRepository",
    "ResultRepository",
]
