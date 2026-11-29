"""Deterministic benchmark harness (Section 15.8).

Executes CP-SAT and deterministic baselines B1-B4 across canonical counterexamples
and seeded synthetic 10- and 25-block instances using identical compute settings.
Writes real measured outputs to benchmarks/results/results.json and results.csv.
"""

from __future__ import annotations

import csv
import hashlib
import json
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any, Protocol

REPO_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = REPO_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from app.optimizer import Scenario, ScheduleResult, SolverStatus, run_baseline, solve
from app.optimizer.extraction import summarize_schedule_economics
from app.schemas import VerificationReport
from app.verification import verify_schedule as verify_candidate
from backend.tests.optimizer.fixtures import (
    fixture_a_housing_cascade,
    fixture_b_financial_deadlock,
    fixture_c_crew_bottleneck,
    fixture_d_housing_compatibility,
)


class VerificationOutcome(Protocol):
    @property
    def verified(self) -> bool: ...


VerifySchedule = Callable[[Scenario, ScheduleResult], VerificationOutcome]


def scenario_sha256(scenario: Scenario) -> str:
    canonical = json.dumps(scenario.model_dump(mode="json"), sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def load_scenarios() -> list[Scenario]:
    synth_dir = REPO_ROOT / "data" / "synthetic"
    s10 = Scenario.model_validate(json.loads((synth_dir / "benchmark_10.json").read_text(encoding="utf-8")))
    s25 = Scenario.model_validate(json.loads((synth_dir / "benchmark_25.json").read_text(encoding="utf-8")))
    return [
        fixture_a_housing_cascade(),
        fixture_b_financial_deadlock(),
        fixture_c_crew_bottleneck(),
        fixture_d_housing_compatibility(),
        s10,
        s25,
    ]


def record_row(
    scenario: Scenario,
    sc_hash: str,
    algorithm: str,
    res: ScheduleResult,
    verify_schedule: VerifySchedule | None = None,
) -> dict[str, Any]:
    status = res.status.value
    verification_status = "NOT_APPLICABLE"
    failure_reason = None
    crew_utilization_percent = None
    housing_compatibility_passed = None
    econ: dict[str, int] = {}
    if res.status in (SolverStatus.OPTIMAL, SolverStatus.FEASIBLE):
        if verify_schedule is None:
            verification_status = "PENDING_INDEPENDENT_VERIFIER"
        else:
            report = verify_schedule(scenario, res)
            verification_status = "PASSED" if report.verified else "FAILED"
            if isinstance(report, VerificationReport) and report.verified:
                housing_check = next(
                    (check for check in report.checks if check.check_id == "housing_compatibility_allocation"), None,
                )
                if housing_check is not None:
                    housing_compatibility_passed = housing_check.passed
                makespan = max((item.completion_period for item in res.schedule), default=0)
                if makespan:
                    crew_limit = scenario.max_parallel_crews
                    crew_periods = sum(crew_limit - state.available_crews for state in report.period_states[:makespan])
                    crew_utilization_percent = round(100 * crew_periods / (crew_limit * makespan), 2)
        if verification_status == "FAILED":
            failure_reason = "Independent replay rejected the candidate schedule"
        else:
            econ = summarize_schedule_economics(scenario, res.schedule)
    else:
        if isinstance(res.diagnostics, dict):
            failure_reason = (
                res.diagnostics.get("failure_reason")
                or res.diagnostics.get("reason")
                or res.diagnostics.get("error")
            )
            status = res.diagnostics.get("failure_code", status)
        if failure_reason is None:
            failure_reason = res.solver_metadata.get("failure_reason") or res.status.value

    return {
        "instance_id": scenario.scenario_id,
        "num_blocks": sum(1 for b in scenario.blocks if b.required_redevelopment),
        "algorithm": algorithm,
        "scenario_hash": sc_hash,
        "status": status,
        "verification_status": verification_status,
        "runtime_ms": round(res.solver_runtime_ms or 0.0, 3),
        "total_cost_inr": econ.get("total_cost_inr"),
        "makespan_periods": econ.get("makespan_periods"),
        "final_cash_balance_inr": econ.get("final_cash_balance_inr"),
        "min_cash_balance_inr": econ.get("min_cash_balance_inr"),
        "livelihood_penalty": econ.get("total_livelihood_penalty"),
        "housing_compatibility_passed": housing_compatibility_passed,
        "crew_utilization_percent": crew_utilization_percent,
        "objective_value": res.objective_value,
        "best_objective_bound": res.best_objective_bound,
        "failure_reason": failure_reason,
    }


def main(verify_schedule: VerifySchedule | None = None) -> int:
    scenarios = load_scenarios()
    rows: list[dict[str, Any]] = []
    preset = "balanced"
    time_limit = 10.0
    seed = 42
    workers = 1  # Single-worker deterministic runs for reproducible comparison
    if verify_schedule is None:
        def verify_schedule(scenario: Scenario, result: ScheduleResult) -> VerificationOutcome:
            return verify_candidate(scenario, result, plan_id=f"benchmark_{scenario.scenario_id}")

    for sc in scenarios:
        sc_hash = scenario_sha256(sc)
        cp_res = solve(
            sc,
            preset=preset,
            time_limit_seconds=time_limit,
            num_search_workers=workers,
            random_seed=seed,
            enforce_public_bounds=True,
        )
        rows.append(record_row(sc, sc_hash, "cp_sat", cp_res, verify_schedule))

        for b_code in ("B1", "B2", "B3", "B4"):
            b_res = run_baseline(sc, b_code, preset=preset)
            algo_name = b_res.solver_metadata.get("algorithm", b_code)
            rows.append(record_row(sc, sc_hash, f"{b_code}_{algo_name}", b_res, verify_schedule))

    results_dir = REPO_ROOT / "benchmarks" / "results"
    results_dir.mkdir(parents=True, exist_ok=True)

    payload = {
        "preset": preset,
        "compute_settings": {
            "time_limit_seconds": time_limit,
            "num_search_workers": workers,
            "random_seed": seed,
        },
        "results": rows,
    }
    (results_dir / "results.json").write_text(json.dumps(payload, indent=2), encoding="utf-8")

    fieldnames = list(rows[0].keys())
    with (results_dir / "results.csv").open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)

    print(f"Recorded {len(rows)} benchmark runs to {results_dir}")
    return int(any(
        row["verification_status"] == "FAILED" or row["status"] in ("ERROR", "MODEL_INVALID")
        for row in rows
    ))


if __name__ == "__main__":
    raise SystemExit(main())
