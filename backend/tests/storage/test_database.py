"""Database initialization, pragmas, transactions and constraints."""

from __future__ import annotations

import sqlite3

import pytest

from app.storage import Database, SCHEMA_VERSION, StorageError


def _insert_scenario(conn, scenario_id: str = "S1") -> None:
    conn.execute(
        """
        INSERT INTO scenarios (
            scenario_id, name, dataset_kind, schema_version,
            content_json, content_sha256, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (scenario_id, "Scenario", "synthetic", "1.0", "{}", "0" * 64, "t0", "t0"),
    )


def _insert_job(
    conn,
    *,
    job_id: str = "J1",
    scenario_id: str = "S1",
    status: str = "PENDING",
    solver_status: str | None = None,
    plan_id: str | None = None,
    error_message: str | None = None,
    attempts: int = 0,
    max_attempts: int = 3,
) -> None:
    conn.execute(
        """
        INSERT INTO jobs (
            job_id, scenario_id, preset, status, solver_status, plan_id,
            error_message, attempts, max_attempts, created_at, updated_at
        ) VALUES (?, ?, 'balanced', ?, ?, ?, ?, ?, ?, 't0', 't0')
        """,
        (
            job_id,
            scenario_id,
            status,
            solver_status,
            plan_id,
            error_message,
            attempts,
            max_attempts,
        ),
    )


def test_initialize_creates_tables_indexes_and_version(db):
    tables = {
        row[0]
        for row in db.query_all(
            "SELECT name FROM sqlite_master WHERE type = 'table'"
        )
    }
    assert {"datasets", "scenarios", "jobs", "results"} <= tables

    indexes = {
        row[0]
        for row in db.query_all(
            "SELECT name FROM sqlite_master WHERE type = 'index'"
        )
    }
    assert {
        "idx_scenarios_created",
        "idx_datasets_kind",
        "idx_jobs_status_created",
        "idx_jobs_scenario_created",
        "idx_jobs_plan",
        "idx_results_scenario_created",
        "idx_results_verification",
    } <= indexes
    assert db.schema_version == SCHEMA_VERSION


def test_initialize_is_idempotent(db):
    db.initialize()
    db.initialize()
    assert db.schema_version == SCHEMA_VERSION


def test_initialize_rejects_newer_schema(db):
    db.execute(f"PRAGMA user_version = {SCHEMA_VERSION + 1}")
    with pytest.raises(StorageError):
        db.initialize()


def test_initialize_cannot_run_inside_transaction(db):
    with pytest.raises(StorageError):
        with db.transaction():
            db.initialize()


def test_foreign_keys_are_enabled(db):
    assert db.scalar("PRAGMA foreign_keys") == 1


def test_foreign_key_rejects_unknown_scenario(db):
    with pytest.raises(sqlite3.IntegrityError):
        db.execute(
            """
            INSERT INTO jobs (
                job_id, scenario_id, preset, status, created_at, updated_at
            ) VALUES ('J1', 'MISSING', 'balanced', 'PENDING', 't0', 't0')
            """
        )


def test_file_database_uses_wal(db):
    assert str(db.query_one("PRAGMA journal_mode")[0]).lower() == "wal"


def test_in_memory_database_works():
    memory = Database(":memory:")
    memory.initialize()
    assert str(memory.query_one("PRAGMA journal_mode")[0]).lower() == "memory"
    memory.close()


def test_transaction_commits(db):
    with db.transaction() as conn:
        _insert_scenario(conn)
    assert db.scalar("SELECT scenario_id FROM scenarios") == "S1"


def test_transaction_rolls_back_on_error(db):
    with pytest.raises(RuntimeError):
        with db.transaction() as conn:
            _insert_scenario(conn)
            raise RuntimeError("boom")
    assert db.scalar("SELECT COUNT(*) FROM scenarios") == 0


def test_nested_transaction_rolls_back_only_inner_savepoint(db):
    with db.transaction() as conn:
        _insert_scenario(conn, "OUTER")
        with pytest.raises(RuntimeError):
            with db.transaction() as inner:
                _insert_scenario(inner, "INNER")
                raise RuntimeError("inner boom")

    assert db.scalar("SELECT scenario_id FROM scenarios") == "OUTER"
    assert db.scalar("SELECT COUNT(*) FROM scenarios") == 1


def test_completed_job_requires_plan_and_solver_status(db):
    with db.transaction() as conn:
        _insert_scenario(conn)
        with pytest.raises(sqlite3.IntegrityError):
            _insert_job(
                conn,
                status="COMPLETED",
                solver_status="OPTIMAL",
                plan_id=None,
            )

    with db.transaction() as conn:
        with pytest.raises(sqlite3.IntegrityError):
            _insert_job(
                conn,
                job_id="J2",
                status="COMPLETED",
                solver_status=None,
                plan_id="PLAN1",
            )


def test_failed_job_requires_error_message(db):
    with db.transaction() as conn:
        _insert_scenario(conn)
        with pytest.raises(sqlite3.IntegrityError):
            _insert_job(conn, status="FAILED", error_message=None)


def test_invalid_status_is_rejected(db):
    with db.transaction() as conn:
        _insert_scenario(conn)
        with pytest.raises(sqlite3.IntegrityError):
            _insert_job(conn, status="DONE")


def test_attempts_cannot_exceed_budget(db):
    with db.transaction() as conn:
        _insert_scenario(conn)
        with pytest.raises(sqlite3.IntegrityError):
            _insert_job(conn, status="QUEUED", attempts=4, max_attempts=3)


def test_query_helpers(db):
    with db.transaction() as conn:
        _insert_scenario(conn, "A")
        _insert_scenario(conn, "B")

    rows = db.query_all("SELECT scenario_id FROM scenarios ORDER BY scenario_id")
    assert [row[0] for row in rows] == ["A", "B"]
    assert db.query_one(
        "SELECT scenario_id FROM scenarios WHERE scenario_id = ?", ("A",)
    )[0] == "A"
    assert db.query_one("SELECT 1 WHERE 0") is None
    assert db.scalar("SELECT COUNT(*) FROM scenarios") == 2


def test_from_env(tmp_path, monkeypatch):
    target = tmp_path / "env.db"
    monkeypatch.setenv("PUNARNIRMAN_DB_PATH", str(target))
    database = Database.from_env()
    database.initialize()
    assert target.exists()
    database.close()


def test_close_prevents_further_queries(tmp_path):
    database = Database(tmp_path / "closed.db")
    database.initialize()
    database.close()
    with pytest.raises(sqlite3.ProgrammingError):
        database.query_one("SELECT 1")
