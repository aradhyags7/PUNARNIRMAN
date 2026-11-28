"""Comprehensive test suite for PUNARNIRMAN optimization engine."""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.optimizer import (
    Block,
    BlockConfiguration,
    CostIncreaseDisruption,
    HousingCounts,
    LandStatus,
    ReplanRequest,
    Scenario,
    SolverStatus,
    diagnose,
    replan,
    run_baseline,
    solve,
    solve_exhaustive,
)
from app.optimizer.extraction import summarize_schedule_economics
from app.optimizer.replan import apply_basis_points_increase

from .fixtures import (
    fixture_a_housing_cascade,
    fixture_b_financial_deadlock,
    fixture_c_crew_bottleneck,
    fixture_d_housing_compatibility,
    fixture_multiconfig_small,
)


def test_fixture_a_housing_cascade_cpsat_and_exhaustive() -> None:
    sc = fixture_a_housing_cascade()
    res_ex = solve_exhaustive(sc, preset="balanced")
    res_cp = solve(sc, preset="balanced", time_limit_seconds=5.0, num_search_workers=1)

    assert res_ex.status == SolverStatus.OPTIMAL
    assert res_cp.status == SolverStatus.OPTIMAL
    assert res_cp.objective_value == res_ex.objective_value
    assert [item.block_id for item in res_cp.schedule] == ["B", "D", "C", "A"]
    assert res_cp.solver_metadata["makespan_periods"] == 4


def test_fixture_b_financial_deadlock_beats_greedy() -> None:
    sc = fixture_b_financial_deadlock()

    # B1 (smallest occupied) & B2 (largest net capacity) both pick A first and deadlock.
    b1 = run_baseline(sc, "B1")
    b2 = run_baseline(sc, "B2")
    assert b1.status == SolverStatus.INFEASIBLE
    assert b2.status == SolverStatus.INFEASIBLE
    assert b1.solver_metadata["heuristic_deadlock"] is True

    # CP-SAT and exhaustive find B@0 -> A@2 with ₹2 crore final balance
    ex = solve_exhaustive(sc, preset="balanced")
    cp = solve(sc, preset="balanced", time_limit_seconds=5.0, num_search_workers=1)
    assert ex.status == SolverStatus.OPTIMAL
    assert cp.status == SolverStatus.OPTIMAL
    assert cp.objective_value == ex.objective_value

    by_block = {item.block_id: item for item in cp.schedule}
    assert by_block["B"].start_period == 0
    assert by_block["B"].completion_period == 1
    assert by_block["A"].start_period == 2
    assert by_block["A"].completion_period == 3
    assert cp.solver_metadata["final_cash_balance_inr"] == 20_000_000
    assert cp.solver_metadata["min_cash_balance_inr"] == 20_000_000


def test_fixture_c_crew_bottleneck_optimal_vs_smallest_first() -> None:
    sc = fixture_c_crew_bottleneck()
    b1 = run_baseline(sc, "B1", preset="accelerated")
    cp = solve(sc, preset="accelerated", time_limit_seconds=5.0, num_search_workers=1)

    assert b1.status == SolverStatus.FEASIBLE
    assert b1.solver_metadata["makespan_periods"] == 7

    assert cp.status == SolverStatus.OPTIMAL
    assert cp.solver_metadata["makespan_periods"] == 6
    assert cp.objective_value < b1.objective_value


def test_fixture_d_housing_compatibility_requires_b_before_a() -> None:
    sc = fixture_d_housing_compatibility()
    ex = solve_exhaustive(sc, preset="balanced")
    cp = solve(sc, preset="balanced", time_limit_seconds=5.0, num_search_workers=1)

    assert ex.status == SolverStatus.OPTIMAL
    assert cp.status == SolverStatus.OPTIMAL
    assert cp.objective_value == ex.objective_value

    by_block = {item.block_id: item for item in cp.schedule}
    assert by_block["B"].completion_period <= by_block["A"].start_period


@pytest.mark.parametrize("preset", ["economic", "accelerated", "balanced"])
def test_exact_reference_matches_cpsat_across_presets(preset: str) -> None:
    sc = fixture_multiconfig_small()
    ex = solve_exhaustive(sc, preset=preset)
    cp = solve(sc, preset=preset, time_limit_seconds=5.0, num_search_workers=1)

    assert ex.status == SolverStatus.OPTIMAL
    assert cp.status == SolverStatus.OPTIMAL
    assert cp.objective_value == ex.objective_value


def test_presets_produce_distinct_tradeoffs() -> None:
    sc = fixture_multiconfig_small()
    econ = solve(sc, preset="economic", time_limit_seconds=5.0, num_search_workers=1)
    accel = solve(sc, preset="accelerated", time_limit_seconds=5.0, num_search_workers=1)

    assert econ.solver_metadata["total_cost_inr"] <= accel.solver_metadata["total_cost_inr"]
    assert accel.solver_metadata["makespan_periods"] <= econ.solver_metadata["makespan_periods"]


def test_negative_zero_starter_housing_infeasible() -> None:
    sc = fixture_b_financial_deadlock().model_copy(
        update={"starter_housing": HousingCounts(standard=0, accessible=0, livelihood=0)}
    )
    ex = solve_exhaustive(sc, preset="balanced")
    cp = solve(sc, preset="balanced", time_limit_seconds=5.0, num_search_workers=1)
    assert ex.status == SolverStatus.INFEASIBLE
    assert cp.status == SolverStatus.INFEASIBLE


def test_negative_insufficient_capital_infeasible() -> None:
    sc = fixture_b_financial_deadlock().model_copy(update={"initial_capital_inr": 30_000_000})
    ex = solve_exhaustive(sc, preset="balanced")
    cp = solve(sc, preset="balanced", time_limit_seconds=5.0, num_search_workers=1)
    assert ex.status == SolverStatus.INFEASIBLE
    assert cp.status == SolverStatus.INFEASIBLE


def test_negative_completion_beyond_horizon_infeasible() -> None:
    sc = fixture_b_financial_deadlock().model_copy(update={"horizon_periods": 2})
    ex = solve_exhaustive(sc, preset="balanced")
    cp = solve(sc, preset="balanced", time_limit_seconds=5.0, num_search_workers=1)
    assert ex.status == SolverStatus.INFEASIBLE
    assert cp.status == SolverStatus.INFEASIBLE


def test_negative_required_on_restricted_land_rejected() -> None:
    sc_dict = fixture_b_financial_deadlock().model_dump()
    sc_dict["blocks"][0]["land_status"] = "restricted"
    with pytest.raises(ValidationError):
        Scenario.model_validate(sc_dict)


def test_excluded_block_has_zero_starts() -> None:
    sc_dict = fixture_b_financial_deadlock().model_dump()
    sc_dict["blocks"].append(
        Block(
            block_id="C_EXCLUDED",
            land_status=LandStatus.RESTRICTED,
            required_redevelopment=False,
            existing_households=HousingCounts(standard=50, accessible=0, livelihood=0),
            provenance_ref="SYNTHETIC_001",
            configurations=[
                BlockConfiguration(
                    configuration_id="C1",
                    duration_periods=1,
                    crew_requirement=1,
                    rehab_capacity=HousingCounts(standard=50, accessible=0, livelihood=0),
                    total_cost_inr=1_000_000,
                    sale_revenue_inr=0,
                    provenance_ref="SYNTHETIC_001",
                )
            ],
        ).model_dump()
    )
    sc = Scenario.model_validate(sc_dict)
    cp = solve(sc, preset="balanced", time_limit_seconds=5.0, num_search_workers=1)
    assert cp.status == SolverStatus.OPTIMAL
    assert all(item.block_id != "C_EXCLUDED" for item in cp.schedule)


def test_adaptive_replan_cost_shock_preserves_prior_commitments() -> None:
    sc = fixture_b_financial_deadlock().model_copy(update={"initial_capital_inr": 80_000_000})
    orig = solve(sc, preset="balanced", time_limit_seconds=5.0, num_search_workers=1)
    assert orig.status == SolverStatus.OPTIMAL

    # Shock at period 2 (+25% = 2500 bps): B starts at t=0 (<2) so B stays at 40M;
    # A starts at >=2 so A's 60M increases by 25% to 75M.
    # Cash after B's start: 80M - 40M = 40M; after B's revenue at t=2: 40M + 60M = 100M >= 75M.
    req = ReplanRequest(
        plan_id="PLAN_ORIG_001",
        disruption=CostIncreaseDisruption(
            type="construction_cost_increase",
            effective_period=2,
            increase_basis_points=2500,
        ),
        preset="balanced",
    )
    revised = replan(sc, orig, req, time_limit_seconds=5.0, num_search_workers=1)
    assert revised.status == SolverStatus.OPTIMAL
    assert revised.solver_metadata["parent_plan_id"] == "PLAN_ORIG_001"
    assert revised.solver_metadata["total_cost_inr"] == 40_000_000 + 75_000_000
    assert apply_basis_points_increase(60_000_001, 2500) == 75_000_002  # ceiling rounding check


def test_adaptive_replan_infeasible_when_cash_exceeded() -> None:
    sc = fixture_b_financial_deadlock()  # initial_capital=60M -> after B revenue total cash is 80M? Wait: 60-40+60=80M, A@2 costs 75M <= 80M!
    # With initial_capital=50M, B@0 leaves 10M, B rev@2 gives 70M < 75M shocked cost of A!
    sc_tight = sc.model_copy(update={"initial_capital_inr": 50_000_000})
    orig = solve(sc_tight, preset="balanced", time_limit_seconds=5.0, num_search_workers=1)
    assert orig.status == SolverStatus.OPTIMAL

    req = ReplanRequest(
        plan_id="PLAN_TIGHT_001",
        disruption=CostIncreaseDisruption(
            type="construction_cost_increase",
            effective_period=2,
            increase_basis_points=2500,
        ),
        preset="balanced",
    )
    revised = replan(sc_tight, orig, req, time_limit_seconds=5.0, num_search_workers=1)
    assert revised.status == SolverStatus.INFEASIBLE


def test_diagnostics_housing_and_capital_minimums() -> None:
    # Scenario needing 1 more accessible starter home (capital is fine)
    sc_housing_short = fixture_d_housing_compatibility().model_copy(
        update={
            "blocks": [
                fixture_d_housing_compatibility().blocks[0],
                fixture_d_housing_compatibility().blocks[1].model_copy(
                    update={
                        "configurations": [
                            fixture_d_housing_compatibility().blocks[1].configurations[0].model_copy(
                                update={"rehab_capacity": HousingCounts(standard=2, accessible=0, livelihood=0)}
                            )
                        ]
                    }
                ),
            ]
        }
    )
    diag_h = diagnose(sc_housing_short, time_limit_seconds=5.0, num_search_workers=1)
    assert diag_h.status == "OPTIMAL"
    assert diag_h.starter_housing_status == "minimum"
    assert diag_h.additional_starter_housing is not None
    assert diag_h.additional_starter_housing.accessible == 1
    assert diag_h.capital_status == "infeasible"

    # Scenario needing 10M more initial capital (housing is fine)
    sc_cap_short = fixture_b_financial_deadlock().model_copy(update={"initial_capital_inr": 30_000_000})
    diag_c = diagnose(sc_cap_short, time_limit_seconds=5.0, num_search_workers=1)
    assert diag_c.status == "OPTIMAL"
    assert diag_c.capital_status == "minimum"
    assert diag_c.additional_initial_capital_inr == 10_000_000


def test_baselines_all_strategies_run_cleanly() -> None:
    sc = fixture_a_housing_cascade()
    for strat in ("B1", "B2", "B3", "B4"):
        res = run_baseline(sc, strat)
        assert res.status in (SolverStatus.FEASIBLE, SolverStatus.INFEASIBLE)
        if res.status == SolverStatus.FEASIBLE:
            econ = summarize_schedule_economics(sc, res.schedule)
            assert econ["min_cash_balance_inr"] >= 0


def test_solver_timeout_returns_unknown_not_infeasible() -> None:
    """Section 8.1 & 11.10: Timeout must map to UNKNOWN, never INFEASIBLE."""
    import json
    from pathlib import Path

    synth_25 = Path(__file__).resolve().parents[3] / "data" / "synthetic" / "benchmark_25.json"
    sc = Scenario.model_validate(json.loads(synth_25.read_text(encoding="utf-8")))
    # Ultra-short budget on a 25-block multi-config instance triggers solver timeout
    res = solve(sc, preset="balanced", time_limit_seconds=1e-6, num_search_workers=1, random_seed=42)
    assert res.status != SolverStatus.INFEASIBLE
    assert res.status in (SolverStatus.UNKNOWN, SolverStatus.FEASIBLE, SolverStatus.OPTIMAL)

