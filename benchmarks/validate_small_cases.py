"""Validate CP-SAT against the exact exhaustive reference on small instances."""

from __future__ import annotations

import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = REPO_ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from app.optimizer import HousingCounts, SolverStatus, solve, solve_exhaustive
from backend.tests.optimizer.fixtures import (
    fixture_a_housing_cascade,
    fixture_b_financial_deadlock,
    fixture_c_crew_bottleneck,
    fixture_d_housing_compatibility,
    fixture_multiconfig_small,
)


def main() -> int:
    cases = [
        ("fixture_a_balanced", fixture_a_housing_cascade(), "balanced"),
        ("fixture_b_balanced", fixture_b_financial_deadlock(), "balanced"),
        ("fixture_c_balanced", fixture_c_crew_bottleneck(), "balanced"),
        ("fixture_d_balanced", fixture_d_housing_compatibility(), "balanced"),
        ("multiconfig_economic", fixture_multiconfig_small(), "economic"),
        ("multiconfig_accelerated", fixture_multiconfig_small(), "accelerated"),
        ("multiconfig_balanced", fixture_multiconfig_small(), "balanced"),
        (
            "infeasible_zero_starter",
            fixture_b_financial_deadlock().model_copy(
                update={"starter_housing": HousingCounts(standard=0, accessible=0, livelihood=0)}
            ),
            "balanced",
        ),
        (
            "infeasible_low_capital",
            fixture_b_financial_deadlock().model_copy(update={"initial_capital_inr": 30_000_000}),
            "balanced",
        ),
    ]

    failures = 0
    for name, scenario, preset in cases:
        ex = solve_exhaustive(scenario, preset=preset)
        cp = solve(scenario, preset=preset, time_limit_seconds=5.0, num_search_workers=1, random_seed=42)
        match = ex.status == cp.status and (
            ex.status != SolverStatus.OPTIMAL or ex.objective_value == cp.objective_value
        )
        print(
            f"[{name}] exhaustive={ex.status.value} (obj={ex.objective_value}) | "
            f"cp_sat={cp.status.value} (obj={cp.objective_value}) | match={match}"
        )
        if not match:
            failures += 1

    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
