"""SQLite connection management, schema v1 and explicit transactions.

Design choices
--------------
- Standard-library ``sqlite3`` only: no ORM, no migration dependency. The DDL
  is idempotent (``CREATE ... IF NOT EXISTS``) and the schema version is kept
  in ``PRAGMA user_version``.
- One connection per :class:`Database` instance, guarded by a re-entrant lock.
  SQLite serialises writers anyway; the lock makes the Python-side transaction
  nesting deterministic. Workers in separate processes open their own
  ``Database`` (WAL + ``busy_timeout`` handle cross-process contention).
- Every write path uses ``BEGIN IMMEDIATE`` so read-modify-write transitions
  cannot interleave with another writer. Nested calls use SAVEPOINTs.
- Foreign keys are enabled per connection; SQLite defaults them OFF.
"""

from __future__ import annotations

import os
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator, Sequence

from .models import StorageError

SCHEMA_VERSION = 2
"""Current schema version stored in ``PRAGMA user_version``."""

_JOBS_SCHEMA = """
CREATE TABLE IF NOT EXISTS jobs (
    job_id           TEXT PRIMARY KEY,
    scenario_id      TEXT NOT NULL REFERENCES scenarios(scenario_id) ON DELETE RESTRICT,
    preset           TEXT NOT NULL CHECK (preset IN ('economic', 'accelerated', 'balanced')),
    idempotency_key  TEXT UNIQUE,
    status           TEXT NOT NULL CHECK (status IN (
                         'PENDING', 'QUEUED', 'RUNNING',
                         'VERIFYING', 'COMPLETED', 'FAILED'
                     )),
    solver_status    TEXT CHECK (solver_status IS NULL OR solver_status IN (
                         'OPTIMAL', 'FEASIBLE', 'INFEASIBLE',
                         'UNKNOWN', 'MODEL_INVALID', 'ERROR'
                     )),
    plan_id          TEXT,
    error_code       TEXT,
    error_message    TEXT,
    attempts         INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    max_attempts     INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts > 0),
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL,
    queued_at        TEXT,
    started_at       TEXT,
    finished_at      TEXT,
    CHECK (attempts <= max_attempts),
    CHECK (status <> 'PENDING' OR attempts = 0),
    CHECK (status <> 'COMPLETED' OR solver_status IS NOT NULL),
    CHECK (status <> 'COMPLETED' OR plan_id IS NOT NULL
           OR solver_status IN ('INFEASIBLE', 'UNKNOWN')),
    CHECK (status <> 'FAILED' OR error_message IS NOT NULL)
);
"""

_SCHEMA_SQL = f"""
CREATE TABLE IF NOT EXISTS datasets (
    dataset_id       TEXT PRIMARY KEY,
    kind             TEXT NOT NULL,
    object_key       TEXT NOT NULL UNIQUE,
    content_sha256   TEXT NOT NULL,
    size_bytes       INTEGER NOT NULL CHECK (size_bytes >= 0),
    metadata_json    TEXT,
    created_at       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scenarios (
    scenario_id      TEXT PRIMARY KEY,
    name             TEXT NOT NULL,
    dataset_kind     TEXT,
    schema_version   TEXT NOT NULL,
    content_json     TEXT NOT NULL,
    content_sha256   TEXT NOT NULL,
    dataset_id       TEXT REFERENCES datasets(dataset_id) ON DELETE RESTRICT,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
);

{_JOBS_SCHEMA}

CREATE TABLE IF NOT EXISTS job_requests (
    job_id            TEXT PRIMARY KEY REFERENCES jobs(job_id) ON DELETE CASCADE,
    scenario_json     TEXT NOT NULL,
    scenario_hash     TEXT NOT NULL,
    replan_json       TEXT,
    available_at      TEXT NOT NULL,
    published_at      TEXT,
    lease_expires_at  TEXT,
    outcome_json      TEXT,
    verification_json TEXT
);

CREATE TABLE IF NOT EXISTS results (
    result_id                 TEXT PRIMARY KEY,
    job_id                    TEXT NOT NULL UNIQUE
                                  REFERENCES jobs(job_id) ON DELETE CASCADE,
    plan_id                   TEXT NOT NULL UNIQUE,
    scenario_id               TEXT NOT NULL
                                  REFERENCES scenarios(scenario_id) ON DELETE RESTRICT,
    schedule_key              TEXT NOT NULL,
    plan_key                  TEXT NOT NULL,
    verification_key          TEXT NOT NULL,
    financial_report_key      TEXT,
    schedule_sha256           TEXT NOT NULL,
    plan_sha256               TEXT NOT NULL,
    verification_sha256       TEXT NOT NULL,
    financial_report_sha256   TEXT,
    verification_status       TEXT NOT NULL CHECK (verification_status IN ('ACCEPTED', 'REJECTED')),
    solver_status             TEXT NOT NULL CHECK (solver_status IN (
                                  'OPTIMAL', 'FEASIBLE', 'INFEASIBLE',
                                  'UNKNOWN', 'MODEL_INVALID', 'ERROR'
                              )),
    financial_summary_json    TEXT,
    created_at                TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scenarios_created
    ON scenarios (created_at);
CREATE INDEX IF NOT EXISTS idx_datasets_kind
    ON datasets (kind);
CREATE INDEX IF NOT EXISTS idx_jobs_status_created
    ON jobs (status, created_at);
CREATE INDEX IF NOT EXISTS idx_jobs_scenario_created
    ON jobs (scenario_id, created_at);
CREATE INDEX IF NOT EXISTS idx_jobs_plan
    ON jobs (plan_id);
CREATE INDEX IF NOT EXISTS idx_job_requests_available
    ON job_requests (available_at, published_at);
CREATE INDEX IF NOT EXISTS idx_job_requests_lease
    ON job_requests (lease_expires_at) WHERE lease_expires_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_results_scenario_created
    ON results (scenario_id, created_at);
CREATE INDEX IF NOT EXISTS idx_results_verification
    ON results (verification_status);
"""


class Database:
    """A SQLite database handle with explicit, nestable transactions."""

    def __init__(
        self,
        path: str | Path = ":memory:",
        *,
        timeout: float = 5.0,
    ) -> None:
        self.path = str(path)
        if self.path != ":memory:":
            Path(self.path).expanduser().parent.mkdir(parents=True, exist_ok=True)

        self._lock = threading.RLock()
        self._depth = 0
        self._initialized = False
        self._conn = sqlite3.connect(
            self.path,
            timeout=timeout,
            isolation_level=None,  # manual BEGIN/COMMIT
            check_same_thread=False,
        )
        self._conn.row_factory = sqlite3.Row
        self._configure()

    # -- construction -----------------------------------------------------

    @classmethod
    def from_env(
        cls,
        env_var: str = "PUNARNIRMAN_DB_PATH",
        *,
        default: str = "punarnirman.db",
    ) -> "Database":
        """Build a database from ``PUNARNIRMAN_DB_PATH`` (default local file)."""
        return cls(
            os.environ.get(env_var)
            or os.environ.get("DATABASE_PATH")
            or default
        )

    @property
    def connection(self) -> sqlite3.Connection:
        return self._conn

    @property
    def schema_version(self) -> int:
        row = self.query_one("PRAGMA user_version")
        return int(row[0]) if row is not None else 0

    def _configure(self) -> None:
        self._conn.execute("PRAGMA foreign_keys = ON")
        self._conn.execute("PRAGMA busy_timeout = 5000")
        if self.path == ":memory:":
            self._conn.execute("PRAGMA journal_mode = MEMORY")
        else:
            self._conn.execute("PRAGMA journal_mode = WAL")
        self._conn.execute("PRAGMA synchronous = NORMAL")

    # -- schema -----------------------------------------------------------

    def initialize(self) -> None:
        """Initialize or migrate the schema under SQLite's cross-process write lock."""
        with self._lock:
            if self._depth:
                raise StorageError("initialize() cannot run inside a transaction")
            # The v1 migration replaces the jobs table and preserves its children.
            # SQLite requires foreign_keys to be changed outside a transaction.
            self._conn.execute("PRAGMA foreign_keys = OFF")
            try:
                with self.transaction() as conn:
                    current = int(conn.execute("PRAGMA user_version").fetchone()[0])
                    if current > SCHEMA_VERSION:
                        raise StorageError(
                            f"database schema version {current} is newer than supported "
                            f"version {SCHEMA_VERSION}"
                        )
                    if current == 1:
                        conn.execute(_JOBS_SCHEMA.replace("IF NOT EXISTS jobs", "jobs_v2", 1))
                        conn.execute("INSERT INTO jobs_v2 SELECT * FROM jobs")
                        conn.execute("DROP TABLE jobs")
                        conn.execute("ALTER TABLE jobs_v2 RENAME TO jobs")
                    for statement in _SCHEMA_SQL.split(";"):
                        if statement.strip():
                            conn.execute(statement)
                    if current == 1 and conn.execute("PRAGMA foreign_key_check").fetchone():
                        raise StorageError("Storage migration would violate foreign keys")
                    conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
            finally:
                self._conn.execute("PRAGMA foreign_keys = ON")
            self._initialized = True

    def ensure_initialized(self) -> None:
        """Initialize on first use (repositories call this)."""
        if not self._initialized:
            self.initialize()

    # -- transactions -----------------------------------------------------

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        """Run a write transaction atomically.

        Outer transactions use ``BEGIN IMMEDIATE``; nested ones use
        SAVEPOINTs so a repository may compose another repository call without
        accidentally committing early.
        """
        with self._lock:
            depth = self._depth
            savepoint = f"punarnirman_sp_{depth}"
            if depth == 0:
                self._conn.execute("BEGIN IMMEDIATE")
            else:
                self._conn.execute(f"SAVEPOINT {savepoint}")
            self._depth = depth + 1
            try:
                yield self._conn
            except BaseException:
                self._depth = depth
                if depth == 0:
                    self._conn.execute("ROLLBACK")
                else:
                    self._conn.execute(f"ROLLBACK TO SAVEPOINT {savepoint}")
                    self._conn.execute(f"RELEASE SAVEPOINT {savepoint}")
                raise
            else:
                self._depth = depth
                if depth == 0:
                    self._conn.execute("COMMIT")
                else:
                    self._conn.execute(f"RELEASE SAVEPOINT {savepoint}")

    # -- query helpers ----------------------------------------------------

    def execute(
        self,
        sql: str,
        parameters: Sequence[Any] = (),
    ) -> sqlite3.Cursor:
        with self._lock:
            return self._conn.execute(sql, parameters)

    def executemany(
        self,
        sql: str,
        parameters: Sequence[Sequence[Any]],
    ) -> sqlite3.Cursor:
        with self._lock:
            return self._conn.executemany(sql, parameters)

    def query_one(
        self,
        sql: str,
        parameters: Sequence[Any] = (),
    ) -> sqlite3.Row | None:
        with self._lock:
            return self._conn.execute(sql, parameters).fetchone()

    def query_all(
        self,
        sql: str,
        parameters: Sequence[Any] = (),
    ) -> list[sqlite3.Row]:
        with self._lock:
            return list(self._conn.execute(sql, parameters).fetchall())

    def scalar(
        self,
        sql: str,
        parameters: Sequence[Any] = (),
    ) -> Any:
        row = self.query_one(sql, parameters)
        return row[0] if row is not None else None

    # -- lifecycle --------------------------------------------------------

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def __enter__(self) -> "Database":
        return self

    def __exit__(self, *exc_info: object) -> None:
        self.close()
