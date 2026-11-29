"""Generate an immutable, versioned cached demonstration snapshot.

Executes the real CP-SAT solver, +25% cost-shock replanner, and independent
event-replay verifier on DHARAVI_SPATIAL_DEMO and writes a single JSON snapshot
to frontend/public/data/demo_snapshot_v1.json for clearly labelled offline
fallback when the local API is unavailable.
"""

from __future__ import annotations

import hashlib
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from app.optimizer import CostIncreaseDisruption, ReplanRequest, replan, solve
from app.schemas import ReplanRequest as SchemaReplanRequest
from app.schemas import Scenario, coerce_schedule_result
from app.services.planning import build_plan
from app.verification import verify_schedule


def main() -> None:
    scenario_path = ROOT / "data" / "synthetic" / "dharavi_spatial_demo.json"
    raw_bytes = scenario_path.read_bytes()
    scenario_hash = hashlib.sha256(raw_bytes).hexdigest()
    scenario = Scenario.model_validate_json(raw_bytes)

    orig_sched_raw = solve(scenario.model_dump(mode="json"), preset="balanced", time_limit_seconds=10.0, num_search_workers=1, random_seed=42)
    orig_sched = coerce_schedule_result(orig_sched_raw)
    orig_plan_id = "SNAPSHOT_DHARAVI_ORIG_V1"
    orig_report = verify_schedule(scenario, orig_sched, orig_plan_id)
    assert orig_report.verified, f"Original snapshot verification failed: {orig_report.discrepancies}"

    orig_job = SimpleNamespace(job_id="snapshot_job_orig_v1", preset="balanced")
    orig_plan = build_plan(orig_job, scenario, scenario_hash, orig_sched, orig_report, None)

    effective_period = 2
    replan_req = ReplanRequest(
        plan_id=orig_plan_id,
        disruption=CostIncreaseDisruption(effective_period=effective_period, increase_basis_points=2500),
        preset="balanced",
    )
    schema_replan = SchemaReplanRequest.model_validate(replan_req.model_dump(mode="json"))
    rev_sched_raw = replan(
        scenario.model_dump(mode="json"),
        orig_sched.model_dump(mode="json"),
        replan_req,
        time_limit_seconds=10.0,
        num_search_workers=1,
        random_seed=42,
    )
    rev_sched = coerce_schedule_result(rev_sched_raw)
    rev_plan_id = "SNAPSHOT_DHARAVI_REPLAN_V1"
    rev_report = verify_schedule(
        scenario,
        rev_sched,
        rev_plan_id,
        disruption=schema_replan.disruption,
        previous_schedule=orig_sched,
    )
    assert rev_report.verified, f"Revised snapshot verification failed: {rev_report.discrepancies}"

    rev_job = SimpleNamespace(job_id="snapshot_job_rev_v1", preset="balanced")
    rev_plan = build_plan(rev_job, scenario, scenario_hash, rev_sched, rev_report, schema_replan)

    snapshot = {
        "schema_version": "1.0",
        "snapshot_id": "DEMO_SNAPSHOT_DHARAVI_V1",
        "snapshot_kind": "cached_verified_demonstration",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "scenario_sha256": scenario_hash,
        "shock_period": effective_period,
        "disclaimer": "Immutable precomputed snapshot produced by OR-Tools CP-SAT and verified by independent replay. Not a live solver run.",
        "scenario": scenario.model_dump(mode="json"),
        "original": {
            "plan": orig_plan.model_dump(mode="json"),
            "report": orig_report.model_dump(mode="json"),
        },
        "revised": {
            "plan": rev_plan.model_dump(mode="json"),
            "report": rev_report.model_dump(mode="json"),
        },
    }

    out_path = ROOT / "frontend" / "public" / "data" / "demo_snapshot_v1.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(snapshot, indent=2), encoding="utf-8")
    print(f"Wrote immutable snapshot {out_path} ({len(out_path.read_bytes())} bytes)")


if __name__ == "__main__":
    main()
