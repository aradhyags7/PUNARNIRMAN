"""Comprehensive test suite for PUNARNIRMAN optimization engine."""

from __future__ import annotations

from types import SimpleNamespace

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
    ScheduleItem,
    ScheduleResult,
    SolverStatus,
    diagnose,
    replan,
    run_baseline,
    solve,
    solve_exhaustive,
)
from app.optimizer.extraction import summarize_schedule_economics
from app.optimizer.objectives import CostFn, _round_ratio
from app.optimizer.replan import apply_basis_points_increase
from benchmarks.run_benchmarks import record_row, scenario_sha256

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
    # Only B (existing=80) can start at period 0 given starter=80; multiple optimal
    # 4-period orders exist (e.g. B->D->C->A and B->A->D->C) with identical objective.
    assert res_cp.schedule[0].block_id == "B"
    assert {item.block_id for item in res_cp.schedule} == {"A", "B", "C", "D"}
    assert res_cp.solver_metadata["makespan_periods"] == 4
    _assert_schedule_satisfies_invariants(sc, res_cp.schedule)
    _assert_schedule_satisfies_invariants(sc, res_ex.schedule)


def test_fixture_b_financial_deadlock_beats_greedy() -> None:
    sc = fixture_b_financial_deadlock()

    # B1 (smallest occupied) & B2 (largest net capacity) both pick A first and deadlock.
    b1 = run_baseline(sc, "B1")
    b2 = run_baseline(sc, "B2")
    for baseline in (b1, b2):
        assert baseline.status == SolverStatus.UNKNOWN
        assert baseline.schedule == []
        assert baseline.solver_metadata["failure_code"] == "HEURISTIC_DEADLOCK"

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


@pytest.mark.parametrize("horizon,realized", [(1, 0), (2, 60_000_000)])
def test_cash_summary_includes_revenue_due_at_terminal_boundary(horizon: int, realized: int) -> None:
    base = fixture_b_financial_deadlock()
    block_b = next(block for block in base.blocks if block.block_id == "B")
    sc = base.model_copy(update={"blocks": [block_b], "horizon_periods": horizon})

    for result in (solve(sc, num_search_workers=1), solve_exhaustive(sc), run_baseline(sc, "B1")):
        assert result.status in (SolverStatus.OPTIMAL, SolverStatus.FEASIBLE)
        _assert_schedule_satisfies_invariants(sc, result.schedule)
        assert result.schedule[0].completion_period == 1
        assert result.solver_metadata["realized_revenue_within_horizon_inr"] == realized
        assert result.solver_metadata["pending_revenue_after_horizon_inr"] == 60_000_000 - realized
        assert result.solver_metadata["min_cash_balance_inr"] == 20_000_000
        assert result.solver_metadata["final_cash_balance_inr"] == 20_000_000 + realized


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


def test_objective_rounding_distinguishes_large_ratios_near_half() -> None:
    assert _round_ratio(3, 2) == 2
    assert _round_ratio(5, 2) == 2
    assert _round_ratio(10**18 + 1, 2 * 10**18) == 1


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
    orig_snapshot = orig.model_dump()
    revised = replan(sc, orig, req, time_limit_seconds=5.0, num_search_workers=1)
    assert revised.status == SolverStatus.OPTIMAL
    assert revised.solver_metadata["parent_plan_id"] == "PLAN_ORIG_001"
    assert revised.solver_metadata["total_cost_inr"] == 40_000_000 + 75_000_000
    assert revised.solver_metadata["final_cash_balance_inr"] == 25_000_000
    assert revised.schedule[0] == orig.schedule[0]
    assert revised.schedule[1].start_period >= req.disruption.effective_period
    _assert_schedule_satisfies_invariants(
        sc,
        revised.schedule,
        cost_fn=lambda _block, cfg, period: cfg.total_cost_inr if period < 2 else 75_000_000,
    )
    assert orig.model_dump() == orig_snapshot
    with pytest.raises(ValueError, match="requires an original plan"):
        replan(sc, revised, req)
    assert apply_basis_points_increase(60_000_001, 2500) == 75_000_002  # ceiling rounding check


@pytest.mark.parametrize("problem", ["scenario_id", "missing", "duplicate", "outside"])
def test_replan_rejects_malformed_parent_schedule(problem: str) -> None:
    sc = fixture_b_financial_deadlock()
    original = solve(sc, num_search_workers=1)
    first = original.schedule[0]
    updates = {
        "scenario_id": {"scenario_id": "different"},
        "missing": {"schedule": [first]},
        "duplicate": {"schedule": [*original.schedule, first]},
        "outside": {"schedule": [
            first.model_copy(update={"start_period": sc.horizon_periods, "completion_period": sc.horizon_periods + 1}),
            *original.schedule[1:],
        ]},
    }
    req = ReplanRequest(
        plan_id="PLAN_ORIG_001",
        disruption=CostIncreaseDisruption(effective_period=2, increase_basis_points=2500),
    )

    with pytest.raises(ValueError, match=problem):
        replan(sc, original.model_copy(update=updates[problem]), req)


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


def test_diagnostics_respects_an_expired_search_budget() -> None:
    result = diagnose(fixture_b_financial_deadlock(), time_limit_seconds=1e-12)
    assert result.status == "UNKNOWN"
    assert result.starter_housing_status == result.capital_status == "unknown"


def test_zero_resource_adjustment_establishes_original_feasibility(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.optimizer import diagnostics

    sc = fixture_b_financial_deadlock()
    unknown = ScheduleResult(scenario_id=sc.scenario_id, status=SolverStatus.UNKNOWN)
    monkeypatch.setattr(diagnostics, "solve", lambda *args, **kwargs: unknown)

    result = diagnose(sc, time_limit_seconds=5.0, num_search_workers=1)
    assert result.status == "NOT_NEEDED"
    assert result.additional_starter_housing is None
    assert result.additional_initial_capital_inr is None


def test_baselines_all_strategies_run_cleanly() -> None:
    sc = fixture_a_housing_cascade()
    for strat in ("B1", "B2", "B3", "B4"):
        res = run_baseline(sc, strat)
        assert res.status == SolverStatus.FEASIBLE
        econ = summarize_schedule_economics(sc, res.schedule)
        assert econ["min_cash_balance_inr"] >= 0


def test_benchmark_records_horizon_exhaustion_as_a_heuristic_outcome() -> None:
    sc = fixture_a_housing_cascade().model_copy(update={"horizon_periods": 2})
    result = run_baseline(sc, "B1")
    assert result.status == SolverStatus.UNKNOWN
    assert result.diagnostics["failure_code"] == "HORIZON_EXHAUSTED"

    row = record_row(sc, scenario_sha256(sc), "B1", result)
    assert row["status"] == "HORIZON_EXHAUSTED"
    assert row["verification_status"] == "NOT_APPLICABLE"
    assert row["total_cost_inr"] is None


@pytest.mark.parametrize("verified", [True, False])
def test_benchmark_exposes_independent_verifier_outcome(verified: bool) -> None:
    sc = fixture_b_financial_deadlock()
    result = solve(sc, num_search_workers=1)

    def verify(candidate_scenario, candidate):
        assert candidate_scenario is sc
        assert candidate is result
        return SimpleNamespace(verified=verified)

    row = record_row(sc, scenario_sha256(sc), "cp_sat", result, verify)
    assert row["verification_status"] == ("PASSED" if verified else "FAILED")
    assert row["total_cost_inr"] == (100_000_000 if verified else None)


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


@pytest.mark.parametrize("budget", [float("nan"), float("inf"), 0.0])
def test_nonpositive_or_nonfinite_solver_budgets_are_rejected(budget: float) -> None:
    sc = fixture_b_financial_deadlock()
    for operation in (solve, diagnose):
        with pytest.raises(ValueError, match="finite and positive"):
            operation(sc, time_limit_seconds=budget)


def test_oversized_housing_is_rejected_before_solving() -> None:
    sc = fixture_b_financial_deadlock().model_copy(
        update={"starter_housing": HousingCounts(standard=2**63, accessible=0, livelihood=0)}
    )
    result = solve(sc)
    assert result.status == SolverStatus.ERROR
    assert "starter_housing" in result.diagnostics["error"]


def _assert_schedule_satisfies_invariants(
    sc: Scenario,
    schedule: list[ScheduleItem],
    cost_fn: CostFn | None = None,
) -> None:
    """Independent 9-step event-replay invariant checker matching Section 11.7 & 13."""
    from app.optimizer.contracts import HOUSING_CATEGORIES, LandStatus
    from app.optimizer.objectives import default_cost_fn

    c_fn = cost_fn or default_cost_fn
    block_map = {b.block_id: b for b in sc.blocks}
    req_ids = {b.block_id for b in sc.blocks if b.required_redevelopment}

    # 1-4: Structural checks
    seen_ids: set[str] = set()
    by_start: dict[int, list] = {}
    by_complete: dict[int, list] = {}
    by_rev: dict[int, list] = {}

    for item in schedule:
        assert item.block_id not in seen_ids, f"Duplicate block {item.block_id}"
        seen_ids.add(item.block_id)
        block = block_map[item.block_id]
        assert block.required_redevelopment, f"Excluded block {item.block_id} scheduled"
        assert block.land_status == LandStatus.SCENARIO_APPROVED
        cfg = next(c for c in block.configurations if c.configuration_id == item.configuration_id)
        assert item.completion_period == item.start_period + cfg.duration_periods
        assert 0 <= item.start_period < sc.horizon_periods
        assert item.completion_period <= sc.horizon_periods

        by_start.setdefault(item.start_period, []).append((block, cfg))
        by_complete.setdefault(item.completion_period, []).append((block, cfg))
        rev_t = item.completion_period + sc.finance_policy.sale_revenue_lag_periods
        by_rev.setdefault(rev_t, []).append((block, cfg))

    assert seen_ids == req_ids, f"Missing required blocks: {req_ids - seen_ids}"

    # 5-14: Period-by-period 9-step event replay
    vacant = sc.starter_housing.as_dict()
    cumulative_demand = {q: 0 for q in HOUSING_CATEGORIES}
    cumulative_cap = {q: 0 for q in HOUSING_CATEGORIES}
    cash = sc.initial_capital_inr
    crews_in_use = 0
    total_pop = sum(b.existing_households.total() for b in sc.blocks if b.required_redevelopment)
    not_relocated = total_pop
    in_rehab = 0

    for t in range(sc.horizon_periods + 1):
        # Steps 1-3: Completions at t
        for _blk, cfg in by_complete.get(t, []):
            crews_in_use -= cfg.crew_requirement
            for q in HOUSING_CATEGORIES:
                cap_q = getattr(cfg.rehab_capacity, q)
                vacant[q] += cap_q
                cumulative_cap[q] += cap_q
        assert crews_in_use >= 0

        # Step 4: Revenue due at t
        for _blk, cfg in by_rev.get(t, []):
            cash += cfg.sale_revenue_inr

        # Steps 5-8: Simultaneous starts at t
        for blk, cfg in by_start.get(t, []):
            for q in HOUSING_CATEGORIES:
                h_q = getattr(blk.existing_households, q)
                vacant[q] -= h_q
                cumulative_demand[q] += h_q
                not_relocated -= h_q
                in_rehab += h_q
            cash -= c_fn(blk, cfg, t)
            crews_in_use += cfg.crew_requirement

        # Step 9: Check invariants at end of period t
        for q in HOUSING_CATEGORIES:
            assert vacant[q] >= 0, f"Period {t} category {q} negative vacant housing {vacant[q]}"
            assert (
                cumulative_demand[q] <= sc.starter_housing.as_dict()[q] + cumulative_cap[q]
            ), f"Period {t} category {q} cascade violated"
        assert not_relocated + in_rehab == total_pop
        assert cash >= 0, f"Period {t} negative cash {cash}"
        assert crews_in_use <= sc.max_parallel_crews, f"Period {t} crew overflow {crews_in_use}"

    assert crews_in_use == not_relocated == 0


def test_structural_duration_exceeding_horizon_is_infeasible_not_model_invalid() -> None:
    sc = fixture_b_financial_deadlock().model_copy(update={"horizon_periods": 1})
    # Change A1 duration to 2 > horizon 1
    sc_dict = sc.model_dump()
    sc_dict["blocks"][0]["configurations"][0]["duration_periods"] = 2
    sc_impossible = Scenario.model_validate(sc_dict)
    cp = solve(sc_impossible, preset="balanced", time_limit_seconds=5.0, num_search_workers=1)
    ex = solve_exhaustive(sc_impossible, preset="balanced")
    assert cp.status == SolverStatus.INFEASIBLE
    assert ex.status == SolverStatus.INFEASIBLE


def test_randomized_cpsat_exhaustive_mathematical_equivalence() -> None:
    """Verify 100% agreement between CP-SAT, exhaustive search, and event-replay invariants
    across 30 seeded heterogeneous small instances covering all 3 presets and lags 0..2.
    """
    import random
    from app.optimizer.contracts import FinancePolicy, ProvenanceRecord

    rng = random.Random(2026)
    presets = ["economic", "accelerated", "balanced"]
    prov = ProvenanceRecord(
        id="RAND_MATH_001",
        category="synthetic",
        source_name="Randomized Mathematical Equivalence Check",
        method="Seeded test generator",
    )

    for idx in range(30):
        n_blocks = rng.randint(2, 4)
        max_crews = rng.randint(1, 3)
        lag = rng.randint(0, 2)
        horizon = rng.randint(4, 8)
        preset = presets[idx % 3]

        blocks = []
        for b_i in range(n_blocks):
            bid = f"R{b_i}"
            h_std = rng.randint(0, 4)
            h_acc = rng.randint(0, 2)
            h_liv = rng.randint(0, 2)
            n_cfgs = rng.randint(1, 3)
            cfgs = []
            for c_i in range(n_cfgs):
                cfgs.append(
                    BlockConfiguration(
                        configuration_id=f"{bid}_C{c_i}",
                        duration_periods=rng.randint(1, 3),
                        crew_requirement=rng.randint(1, max_crews),
                        rehab_capacity=HousingCounts(
                            standard=h_std + rng.randint(0, 3),
                            accessible=h_acc + rng.randint(0, 2),
                            livelihood=h_liv + rng.randint(0, 2),
                        ),
                        total_cost_inr=rng.randint(1, 5) * 10_000_000,
                        sale_revenue_inr=rng.randint(0, 6) * 10_000_000,
                        livelihood_penalty=rng.randint(0, 10),
                        provenance_ref="RAND_MATH_001",
                    )
                )
            blocks.append(
                Block(
                    block_id=bid,
                    land_status=LandStatus.SCENARIO_APPROVED,
                    required_redevelopment=True,
                    existing_households=HousingCounts(
                        standard=h_std, accessible=h_acc, livelihood=h_liv
                    ),
                    provenance_ref="RAND_MATH_001",
                    configurations=cfgs,
                )
            )

        sc = Scenario(
            scenario_id=f"RAND_EQ_{idx:02d}",
            name=f"Randomized equivalence #{idx}",
            horizon_periods=horizon,
            initial_capital_inr=rng.randint(3, 12) * 10_000_000,
            max_parallel_crews=max_crews,
            starter_housing=HousingCounts(
                standard=rng.randint(1, 6),
                accessible=rng.randint(0, 3),
                livelihood=rng.randint(0, 3),
            ),
            finance_policy=FinancePolicy(construction_payment="upfront", sale_revenue_lag_periods=lag),
            blocks=blocks,
            provenance=[prov],
        )

        ex = solve_exhaustive(sc, preset=preset)
        cp = solve(sc, preset=preset, time_limit_seconds=5.0, num_search_workers=1, random_seed=42)

        assert ex.status == cp.status, f"Instance {idx} status mismatch: ex={ex.status}, cp={cp.status}"
        if cp.status == SolverStatus.OPTIMAL:
            assert cp.objective_value == ex.objective_value, (
                f"Instance {idx} objective mismatch: cp={cp.objective_value}, ex={ex.objective_value}"
            )
            _assert_schedule_satisfies_invariants(sc, cp.schedule)
            _assert_schedule_satisfies_invariants(sc, ex.schedule)

        for strat in ("B1", "B2", "B3", "B4"):
            b_res = run_baseline(sc, strat, preset=preset)
            if b_res.status == SolverStatus.FEASIBLE:
                _assert_schedule_satisfies_invariants(sc, b_res.schedule)
                if cp.status == SolverStatus.OPTIMAL:
                    assert b_res.objective_value >= cp.objective_value


