"""Financial invariant tests spanning the whole engine.

Every invariant here is a provable identity of the confirmed model (§4.4,
§5) or the finance-owned derived definitions in ``conventions.py``. The
engine must satisfy them for every input, not just the curated fixtures.
"""

from __future__ import annotations

import pytest

from app.finance import (
    FinanceInputError,
    build_financial_breakdown,
    calculate_metrics,
    compute_construction_ledger,
    compute_period_states,
    compute_revenue_ledger,
)

from .conftest import make_block, make_config, make_item, make_scenario


# A spread of scenarios/schedules exercising different combinations:
# (1) simple one-block, (2) multi-phase with simultaneous starts,
# (3) delayed revenue beyond the horizon, (4) insufficient capital,
# (5) zero revenue, (6) revenue-after-completion with lag.
def _case_one_block():
    return make_scenario(), [make_item()]


def _case_multi_phase():
    scenario = make_scenario(
        initial_capital_inr=150_000_000,
        blocks=[
            make_block("B1", configurations=[make_config("C1", total_cost_inr=30_000_000, sale_revenue_inr=45_000_000, livelihood_penalty=5)]),
            make_block("B2", configurations=[make_config("C2", total_cost_inr=20_000_000, sale_revenue_inr=30_000_000, livelihood_penalty=9)]),
            make_block("B3", configurations=[make_config("C3", total_cost_inr=40_000_000, sale_revenue_inr=55_000_000)]),
        ],
    )
    schedule = [
        make_item("B1", "C1", start_period=0, completion_period=2),
        make_item("B2", "C2", start_period=2, completion_period=4),
        make_item("B3", "C3", start_period=2, completion_period=5),
    ]
    return scenario, schedule


def _case_pending_beyond_horizon():
    scenario = make_scenario()
    schedule = [make_item(start_period=1, completion_period=5)]
    return scenario, schedule


def _case_insufficient_capital():
    scenario = make_scenario(initial_capital_inr=20_000_000)
    schedule = [make_item()]
    return scenario, schedule


def _case_zero_revenue():
    scenario = make_scenario(
        blocks=[make_block(configurations=[make_config("C1", sale_revenue_inr=0)])],
    )
    schedule = [make_item()]
    return scenario, schedule


def _case_lag_zero():
    scenario = make_scenario(sale_revenue_lag_periods=0)
    schedule = [make_item()]
    return scenario, schedule


ALL_CASES = [
    _case_one_block(),
    _case_multi_phase(),
    _case_pending_beyond_horizon(),
    _case_insufficient_capital(),
    _case_zero_revenue(),
    _case_lag_zero(),
]


class TestClosingReconciliation:
    @pytest.mark.parametrize("scenario,schedule", ALL_CASES)
    def test_closing_reconciles_every_period(self, scenario, schedule):
        states = compute_period_states(scenario, schedule)
        for state in states:
            assert (
                state.cash_balance_inr
                == state.opening_cash_balance_inr
                + state.capital_inflow_inr
                + state.sale_revenue_inr
                - state.construction_expenditure_inr
            )

    @pytest.mark.parametrize("scenario,schedule", ALL_CASES)
    def test_final_cash_equals_capital_plus_net_flows(self, scenario, schedule):
        states = compute_period_states(scenario, schedule)
        metrics = calculate_metrics(scenario, states)

        total_inflow = sum(s.capital_inflow_inr for s in states)
        total_expenditure = sum(s.construction_expenditure_inr for s in states)
        total_received = sum(s.sale_revenue_inr for s in states)
        assert (
            metrics.final_cash_balance_inr
            == total_inflow + total_received - total_expenditure
        )


class TestExpenditureInvariants:
    @pytest.mark.parametrize("scenario,schedule", ALL_CASES)
    def test_cumulative_expenditure_equals_sum_of_periods(self, scenario, schedule):
        ledger = compute_construction_ledger(scenario, schedule)
        for t in range(scenario.horizon_periods):
            assert ledger.cumulative_expenditure_inr[t] == sum(
                ledger.period_expenditure_inr[: t + 1]
            )

    @pytest.mark.parametrize("scenario,schedule", ALL_CASES)
    def test_total_cost_matches_metrics(self, scenario, schedule):
        ledger = compute_construction_ledger(scenario, schedule)
        states = compute_period_states(scenario, schedule)
        metrics = calculate_metrics(scenario, states)

        assert metrics.total_cost_inr == ledger.total_cost_inr
        assert metrics.total_cost_inr == sum(
            s.construction_expenditure_inr for s in states
        )

    @pytest.mark.parametrize("scenario,schedule", ALL_CASES)
    def test_remaining_commitment_never_negative_and_ends_zero(self, scenario, schedule):
        ledger = compute_construction_ledger(scenario, schedule)
        assert all(c >= 0 for c in ledger.remaining_commitment_inr)
        assert ledger.remaining_commitment_inr[-1] == 0


class TestRevenueInvariants:
    @pytest.mark.parametrize("scenario,schedule", ALL_CASES)
    def test_revenue_received_exactly_at_receipt_period(self, scenario, schedule):
        """Revenue must not become available before its approved receipt
        period: receipts land exactly at completion + lag, nowhere else."""
        lag = scenario.finance_policy.sale_revenue_lag_periods
        horizon = scenario.horizon_periods
        ledger = compute_revenue_ledger(scenario, schedule)

        expected = [0] * horizon
        for item in schedule:
            receipt_period = item.completion_period + lag
            if receipt_period < horizon:
                expected[receipt_period] += _revenue_of(scenario, item)
        assert ledger.received_by_period_inr == tuple(expected)

    @pytest.mark.parametrize("scenario,schedule", ALL_CASES)
    def test_no_revenue_before_any_completion(self, scenario, schedule):
        """With lag >= 0, no revenue can be received before any block's
        completion period."""
        ledger = compute_revenue_ledger(scenario, schedule)
        earliest_completion = min(
            (item.completion_period for item in schedule), default=0
        )
        for t in range(earliest_completion):
            assert ledger.received_by_period_inr[t] == 0

    @pytest.mark.parametrize("scenario,schedule", ALL_CASES)
    def test_pending_identity(self, scenario, schedule):
        ledger = compute_revenue_ledger(scenario, schedule)
        for t in range(scenario.horizon_periods):
            assert (
                ledger.pending_at_period_end_inr[t]
                == ledger.total_projected_revenue_inr
                - ledger.cumulative_received_inr[t]
            )

    @pytest.mark.parametrize("scenario,schedule", ALL_CASES)
    def test_realized_plus_pending_equals_projected(self, scenario, schedule):
        ledger = compute_revenue_ledger(scenario, schedule)
        assert (
            ledger.realized_within_horizon_inr + ledger.pending_after_horizon_inr
            == ledger.total_projected_revenue_inr
        )


class TestCashPositionIdentities:
    @pytest.mark.parametrize("scenario,schedule", ALL_CASES)
    def test_peak_capital_requirement_identity(self, scenario, schedule):
        """peak = K_0 - min K_t (max over t of Exp_t - Rev_t)."""
        states = compute_period_states(scenario, schedule)
        metrics = calculate_metrics(scenario, states)

        peak = scenario.initial_capital_inr - metrics.min_cash_balance_inr
        assert peak >= 0
        assert peak == _max_net_requirement(scenario, schedule)

    @pytest.mark.parametrize("scenario,schedule", ALL_CASES)
    def test_cash_deficit_identity(self, scenario, schedule):
        """deficit = max(0, peak - K_0) = -min(0, min K_t)."""
        states = compute_period_states(scenario, schedule)
        metrics = calculate_metrics(scenario, states)

        deficit = max(0, -metrics.min_cash_balance_inr)
        peak = scenario.initial_capital_inr - metrics.min_cash_balance_inr
        assert max(0, peak - scenario.initial_capital_inr) == deficit

    @pytest.mark.parametrize("scenario,schedule", ALL_CASES)
    def test_min_cash_never_exceeds_initial_capital(self, scenario, schedule):
        """At t=0, K_0 - Exp_0 <= K_0, so min K_t <= K_0 always."""
        states = compute_period_states(scenario, schedule)
        metrics = calculate_metrics(scenario, states)
        assert metrics.min_cash_balance_inr <= scenario.initial_capital_inr


class TestFeasibilityClassification:
    def test_feasible_when_cash_positive_throughout(self, simple_scenario, simple_schedule):
        breakdown = build_financial_breakdown(
            simple_scenario, simple_schedule,
            compute_period_states(simple_scenario, simple_schedule),
        )
        assert breakdown.totals.financially_feasible is True
        assert breakdown.totals.cash_deficit_inr == 0

    def test_infeasible_when_temporarily_cash_negative(self):
        scenario, schedule = _case_insufficient_capital()
        breakdown = build_financial_breakdown(
            scenario, schedule, compute_period_states(scenario, schedule)
        )
        assert breakdown.totals.financially_feasible is False
        assert breakdown.totals.cash_deficit_inr == 20_000_000

    def test_feasibility_never_assumed_when_states_missing(self, simple_scenario):
        with pytest.raises(FinanceInputError):
            build_financial_breakdown(simple_scenario, [], [])


class TestDeterminismAndTraceability:
    @pytest.mark.parametrize("scenario,schedule", ALL_CASES)
    def test_engine_is_deterministic(self, scenario, schedule):
        first = compute_period_states(scenario, schedule)
        second = compute_period_states(scenario, schedule)

        assert [s.model_dump() for s in first] == [s.model_dump() for s in second]
        assert calculate_metrics(scenario, first) == calculate_metrics(scenario, second)

    @pytest.mark.parametrize("scenario,schedule", ALL_CASES)
    def test_breakdown_traceable_to_period_states(self, scenario, schedule):
        states = compute_period_states(scenario, schedule)
        breakdown = build_financial_breakdown(scenario, schedule, states)

        assert len(breakdown.periods) == len(states)
        for record, state in zip(breakdown.periods, states):
            assert record.period == state.period
            assert record.opening_cash_balance_inr == state.opening_cash_balance_inr
            assert record.capital_inflow_inr == state.capital_inflow_inr
            assert record.construction_expenditure_inr == state.construction_expenditure_inr
            assert record.revenue_received_inr == state.sale_revenue_inr
            assert record.revenue_recognized_inr == state.revenue_recognized_inr
            assert record.pending_revenue_inr == state.pending_revenue_inr
            assert record.livelihood_penalty_inr == state.livelihood_penalty_inr
            assert record.closing_cash_balance_inr == state.cash_balance_inr
            assert record.blocks_completed == state.blocks_completed

        metrics = calculate_metrics(scenario, states)
        totals = breakdown.totals
        assert totals.total_construction_cost_inr == metrics.total_cost_inr
        assert totals.total_revenue_received_inr == metrics.realized_revenue_within_horizon_inr
        assert totals.total_revenue_pending_inr == metrics.pending_revenue_after_horizon_inr
        assert totals.min_cash_balance_inr == metrics.min_cash_balance_inr
        assert totals.final_cash_balance_inr == metrics.final_cash_balance_inr

    @pytest.mark.parametrize("scenario,schedule", ALL_CASES)
    def test_breakdown_carries_assumptions(self, scenario, schedule):
        breakdown = build_financial_breakdown(
            scenario, schedule, compute_period_states(scenario, schedule)
        )
        assert breakdown.currency == "INR"
        assert breakdown.construction_payment_profile == "upfront"
        assert breakdown.sale_revenue_lag_periods == scenario.finance_policy.sale_revenue_lag_periods
        assert breakdown.horizon_periods == scenario.horizon_periods
        assert breakdown.initial_capital_inr == scenario.initial_capital_inr


def _revenue_of(scenario, item) -> int:
    block = next(b for b in scenario.blocks if b.block_id == item.block_id)
    cfg = next(c for c in block.configurations if c.configuration_id == item.configuration_id)
    return cfg.sale_revenue_inr


def _max_net_requirement(scenario, schedule) -> int:
    """max over t of (Exp_t - Rev_t) computed independently from the schedule."""
    horizon = scenario.horizon_periods
    lag = scenario.finance_policy.sale_revenue_lag_periods
    by_period = {t: {"exp": 0, "rev": 0} for t in range(horizon)}
    for item in schedule:
        block = next(b for b in scenario.blocks if b.block_id == item.block_id)
        cfg = next(c for c in block.configurations if c.configuration_id == item.configuration_id)
        by_period[item.start_period]["exp"] += cfg.total_cost_inr
        receipt = item.completion_period + lag
        if receipt < horizon:
            by_period[receipt]["rev"] += cfg.sale_revenue_inr
    net = 0
    peak = 0
    for t in range(horizon):
        net += by_period[t]["exp"] - by_period[t]["rev"]
        peak = max(peak, net)
    return peak
