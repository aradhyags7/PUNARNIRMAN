"""Durable, immutable project revisions and locally leased workflow jobs."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
from time import perf_counter
from uuid import uuid4

from app.storage import Database

from .contracts import Scenario, Schedule, Shock
from .solver import solve
from .verification import verify

SCHEMA = (
    """CREATE TABLE IF NOT EXISTS v2_projects (
        id TEXT PRIMARY KEY, version INTEGER NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS v2_project_versions (
        project_id TEXT NOT NULL REFERENCES v2_projects(id), version INTEGER NOT NULL,
        content TEXT NOT NULL, PRIMARY KEY (project_id, version)
    )""",
    """CREATE TABLE IF NOT EXISTS v2_jobs (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES v2_projects(id), version INTEGER NOT NULL,
        kind TEXT NOT NULL, request TEXT NOT NULL, state TEXT NOT NULL, stage TEXT NOT NULL,
        created_at TEXT NOT NULL, lease_until TEXT, attempt INTEGER NOT NULL DEFAULT 0,
        idempotency_key TEXT UNIQUE, result TEXT, error TEXT
    )""",
    """CREATE TABLE IF NOT EXISTS v2_plans (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES v2_projects(id), version INTEGER NOT NULL,
        parent_id TEXT REFERENCES v2_plans(id), content TEXT NOT NULL
    )""",
    """CREATE INDEX IF NOT EXISTS v2_jobs_state ON v2_jobs(state, created_at)""",
)


def utc():
    return datetime.now(timezone.utc)


def dumps(value):
    return json.dumps(value, separators=(",", ":"), sort_keys=True, ensure_ascii=False)


class WorkflowError(ValueError):
    def __init__(self, status: int, message: str):
        self.status = status
        super().__init__(message)


class ProjectStore:
    def __init__(self, database: Database, state_root):
        self.db = database
        self.root = state_root / "geospatial-v2"
        with self.db.transaction() as conn:
            for statement in SCHEMA:
                conn.execute(statement)

    def create(self, name, boundary):
        from .geography import checked_boundary, facts, mapping

        identifier = "project_" + uuid4().hex
        geo = checked_boundary(boundary)
        content = dumps({"boundary": mapping(geo), "facts": facts(geo)})
        with self.db.transaction() as conn:
            conn.execute("INSERT INTO v2_projects VALUES (?, 1, ?, ?)", (identifier, name.strip(), utc().isoformat()))
            conn.execute("INSERT INTO v2_project_versions VALUES (?, 1, ?)", (identifier, content))
        return self.project(identifier)

    def list(self):
        return [dict(row) for row in self.db.query_all("SELECT * FROM v2_projects ORDER BY created_at DESC LIMIT 100")]

    def project(self, identifier, version=None):
        row = self.db.query_one(
            """SELECT p.id, p.name, p.created_at, r.version, r.content FROM v2_projects p
               JOIN v2_project_versions r ON p.id=r.project_id
               WHERE p.id=? AND r.version=COALESCE(?, p.version)""", (identifier, version),
        )
        if row is None:
            raise WorkflowError(404, "Project or revision not found.")
        return {"id": row["id"], "name": row["name"], "version": row["version"], **json.loads(row["content"])}

    def submit(self, identifier, version, kind, payload, idempotency_key=None):
        identifier_job = "job2_" + uuid4().hex
        body = dumps(payload)
        with self.db.transaction() as conn:
            if idempotency_key:
                existing = conn.execute("SELECT * FROM v2_jobs WHERE idempotency_key=?", (idempotency_key,)).fetchone()
                if existing:
                    if (existing["project_id"], existing["version"], existing["kind"], existing["request"]) != (identifier, version, kind, body):
                        raise WorkflowError(409, "The idempotency key is already assigned to another job.")
                    return {"id": existing["id"], "state": existing["state"]}
            project = conn.execute("SELECT version FROM v2_projects WHERE id=?", (identifier,)).fetchone()
            if not project:
                raise WorkflowError(404, "Project not found.")
            if kind != "replan" and project["version"] != version:
                raise WorkflowError(409, "The project was updated. Reload the current revision.")
            if conn.execute("SELECT count(*) FROM v2_jobs WHERE state IN ('QUEUED','RUNNING')").fetchone()[0] >= 8:
                raise WorkflowError(429, "The local queue is full.")
            if conn.execute("SELECT 1 FROM v2_jobs WHERE project_id=? AND state IN ('QUEUED','RUNNING')", (identifier,)).fetchone():
                raise WorkflowError(409, "A workflow job is already running for this project.")
            conn.execute(
                """INSERT INTO v2_jobs (id, project_id, version, kind, request, state, stage, created_at, idempotency_key)
                   VALUES (?, ?, ?, ?, ?, 'QUEUED', 'Waiting for the local worker', ?, ?)""",
                (identifier_job, identifier, version, kind, body, utc().isoformat(), idempotency_key),
            )
        return {"id": identifier_job, "state": "QUEUED"}

    def job(self, identifier):
        row = self.db.query_one("SELECT * FROM v2_jobs WHERE id=?", (identifier,))
        if not row:
            raise WorkflowError(404, "Workflow job not found.")
        return {**{key: row[key] for key in ("id", "project_id", "version", "kind", "state", "stage", "error")},
                "result": json.loads(row["result"]) if row["result"] else None}

    def plan(self, identifier):
        row = self.db.query_one("SELECT * FROM v2_plans WHERE id=?", (identifier,))
        if not row:
            raise WorkflowError(404, "Verified plan not found.")
        return {"id": row["id"], "project_id": row["project_id"], "project_version": row["version"],
                "parent_id": row["parent_id"], **json.loads(row["content"])}

    def history(self, identifier):
        self.project(identifier)
        rows = self.db.query_all("""SELECT id,version AS project_version,parent_id,
                                    json_extract(content, '$.strategy') AS strategy FROM v2_plans
                                    WHERE project_id=? ORDER BY rowid DESC LIMIT 30""", (identifier,))
        return [dict(row) for row in rows]

    def poll(self, seconds=5):
        with self.db.transaction() as conn:
            now = utc()
            conn.execute("""UPDATE v2_jobs SET state='FAILED', stage='Worker lease expired', error='The worker stopped before completing the job.'
                            WHERE state='RUNNING' AND lease_until<? AND attempt>=2""", (now.isoformat(),))
            row = conn.execute("""SELECT * FROM v2_jobs WHERE state='QUEUED' OR
                                  (state='RUNNING' AND lease_until<? AND attempt<2) ORDER BY created_at LIMIT 1""", (now.isoformat(),)).fetchone()
            if row is None:
                return False
            attempt = row["attempt"] + 1
            conn.execute("UPDATE v2_jobs SET state='RUNNING', attempt=?, lease_until=? WHERE id=?",
                         (attempt, (now + timedelta(minutes=4)).isoformat(), row["id"]))
        revision = self.project(row["project_id"], row["version"])
        def stage(label):
            self.db.execute("UPDATE v2_jobs SET stage=? WHERE id=? AND attempt=?",
                            (label, row["id"], attempt))
        try:
            result, updated, plan = self._run(revision, row["kind"], json.loads(row["request"]), stage, seconds)
            with self.db.transaction() as conn:
                active = conn.execute("SELECT attempt,state FROM v2_jobs WHERE id=?", (row["id"],)).fetchone()
                if active["attempt"] != attempt or active["state"] != "RUNNING":
                    return True
                if updated is not None:
                    version = revision["version"] + 1
                    changed = conn.execute("UPDATE v2_projects SET version=? WHERE id=? AND version=?",
                                           (version, revision["id"], revision["version"]))
                    if changed.rowcount != 1:
                        raise WorkflowError(409, "The project revision changed before this job could publish.")
                    conn.execute("INSERT INTO v2_project_versions VALUES (?, ?, ?)",
                                 (revision["id"], version, dumps(updated)))
                    result["project_version"] = version
                if plan:
                    conn.execute("INSERT INTO v2_plans VALUES (?, ?, ?, ?, ?)",
                                 (plan["id"], revision["id"], revision["version"], plan["parent_id"], dumps(plan["content"])))
                conn.execute("UPDATE v2_jobs SET state='SUCCEEDED', stage='Complete', result=?, lease_until=NULL WHERE id=?",
                             (dumps(result), row["id"]))
        except (ValueError, OSError) as error:
            self._fail(row["id"], attempt, str(error)[:300])
        except Exception:
            import logging
            logging.getLogger(__name__).exception("Redevelopment job failed")
            self._fail(row["id"], attempt, "The worker could not finish this job. Review the local logs or retry.")
        return True

    def _fail(self, identifier, attempt, message):
        self.db.execute("""UPDATE v2_jobs SET state='FAILED', stage='Failed', error=?, lease_until=NULL
                           WHERE id=? AND attempt=? AND state='RUNNING'""", (message, identifier, attempt))

    def _run(self, revision, kind, request, stage, seconds):
        base = {key: revision[key] for key in ("boundary", "facts")}
        if kind == "analyze":
            from .geography import analyze

            assets = analyze(revision["boundary"], request["target"], self.root, stage)
            return {"block_count": len(assets["blocks"]["features"])}, {**base, "assets": assets}, None
        if not revision.get("assets"):
            raise ValueError("Analyze the boundary before preparing a scenario.")
        if kind == "configure":
            from .configuration import Review, generate
            from .geography import checked_boundary

            stage("Validating transit sites and construction envelopes")
            review = Review.model_validate(request)
            prepared = generate(checked_boundary(revision["boundary"]), revision["assets"], review)
            return {"compatible_baseline": prepared["compatible_baseline"]}, {
                **base, "assets": revision["assets"], "review": review.model_dump(), "prepared": prepared,
            }, None
        if not revision.get("prepared"):
            raise ValueError("Review household demand and validate a transit site before optimization.")
        inputs = Scenario.model_validate(revision["prepared"]["scenario"])
        parent = self.plan(request["parent_id"]) if kind == "replan" else None
        options = {"parent": Schedule.model_validate(parent["schedule"]), "shock": Shock.model_validate(request["shock"])} if parent else {}
        stage("Joint transit and redevelopment optimization")
        outcome = solve(inputs, request["strategy"], seconds=seconds, **options)
        if not outcome.schedule:
            return {"status": outcome.status, "diagnostics": outcome.diagnostics}, None, None
        stage("Independent household and cash replay")
        began = perf_counter()
        replay = verify(inputs, outcome.schedule, **options)
        elapsed = (perf_counter() - began) * 1000
        if not replay.accepted:
            return {"status": "REJECTED", "verification": replay.model_dump()}, None, None
        baseline = None
        if kind == "optimize":
            stage("Evaluating the smallest-block-first sequential baseline")
            baseline = solve(inputs, request["strategy"], seconds=seconds, sequential=True)
            baseline_verification = verify(inputs, baseline.schedule) if baseline.schedule else None
            baseline = {"status": baseline.status, "solve_ms": baseline.solve_ms,
                        "verification": baseline_verification.model_dump(exclude={"periods"}) if baseline_verification else None}
        plan_id = "plan2_" + uuid4().hex
        return {"status": outcome.status, "plan_id": plan_id}, None, {
            "id": plan_id, "parent_id": parent["id"] if parent else None,
            "content": {"version": "2.0", "strategy": request["strategy"], "solver": outcome.model_dump(exclude={"schedule"}),
                        "schedule": outcome.schedule.model_dump(), "verification": replay.model_dump(),
                        "verification_ms": elapsed, "baseline": baseline, "shock": request.get("shock")},
        }
