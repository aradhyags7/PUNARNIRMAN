"""Tests for financial metrics aggregation (app/finance/metrics.py)."""

from __future__ import annotations

import pytest

from app.finance import FinanceInputError, calculate_metrics, compute_period_states
from app.schemas import PlanMetrics

from .conftest import make_block, make_config, make_item, make_scenario


class TestSimplePlanMetrics:
    def test_one_block_metrics(self, simple_scenario, simple_schedule):
        states = compute_period_states(simple_scenario, simple_schedule)
        metrics = calculate_metrics(simple_scenario, states)

        assert isinstance(metrics, PlanMetrics)
        assert metrics.total_cost_inr == 40_000_000
        assert metrics.makespan_periods == 4
        assert metrics.total_livelihood_penalty == 0
        assert metrics.realized_revenue_within_horizon_inr == 57_000_000
        assert metrics.pending_revenue_after_horizon_inr == 0
        assert metrics.final_cash_balance_inr == 117_000_000
        assert metrics.min_cash_balance_inr == 60_000_000

    def test_metrics_match_reference_economics(self, simple_scenario, simple_schedule):
        """Field names and semantics mirror summarize_schedule_economics."""
        states = compute_period_states(simple_scenario, simple_schedule)
        metrics = calculate_metrics(simple_scenario, states)

        # Reference definition: realized iff completion + lag < horizon (4+1<6).
        assert metrics.realized_revenue_within_horizon_inr == 57_000_000
        # Reference min-cash: trajectory starts at K_0 = 100M.
        assert metrics.min_cash_balance_inr == 60_000_000


class TestMakespanDerivation:
    def test_makespan_is_last_completion_period(self):
        scenario = make_scenario(
            blocks=[
                make_block(
                    "B1",
                    configurations=[make_config("C1", total_cost_inr=10_000_000)],
                ),
                make_block(
                    "B2",
                    configurations=[make_config("C2", total_cost_inr=10_000_000)],
                ),
            ]
        )
        schedule = [
            make_item("B1", "C1", start_period=0, completion_period=2),
            make_item("B2", "C2", start_period=1, completion_period=5),
        ]
        states = compute_period_states(scenario, schedule)
        metrics = calculate_metrics(scenario, states)

        assert metrics.makespan_periods == 5

    def test_empty_schedule_gives_zero_makespan(self, simple_scenario):
        states = compute_period_states(simple_scenario, [])
        metrics = calculate_metrics(simple_scenario, states)

        assert metrics.makespan_periods == 0
        assert metrics.total_cost_inr == 0


class TestLivelihoodPenalty:
    def test_penalty_totals_across_blocks(self):
        scenario = make_scenario(
            blocks=[
                make_block(
                    "B1",
                    configurations=[make_config("C1", total_cost_inr=10_000_000, livelihood_penalty=7)],
                ),
                make_block(
                    "B2",
                    configurations=[make_config("C2", total_cost_inr=10_000_000, livelihood_penalty=13)],
                ),
            ]
        )
        schedule = [
            make_item("B1", "C1", start_period=0, completion_period=2),
            make_item("B2", "C2", start_period=2, completion_period=4),
        ]
        states = compute_period_states(scenario, schedule)
        metrics = calculate_metrics(scenario, states)

        assert metrics.total_livelihood_penalty == 20


class TestMissingOrInconsistentInputs:
    def test_empty_period_states_raises(self, simple_scenario):
        with pytest.raises(FinanceInputError, match="without period states"):
            calculate_metrics(simple_scenario, [])

    def test_horizon_mismatch_raises(self, simple_scenario, simple_schedule):
        states = compute_period_states(simple_scenario, simple_schedule)
        with pytest.raises(FinanceInputError, match="Expected 6 period states"):
            calculate_metrics(simple_scenario, states[:-1])

    def test_non_contiguous_periods_raise(self, simple_scenario):
        states = compute_period_states(simple_scenario, [make_item()])
        broken = [s.model_copy(update={"period": s.period + 1}) for s in states]
        with pytest.raises(FinanceInputError, match="contiguous"):
            calculate_metrics(simple_scenario, broken)

    def test_duplicate_completion_raises(self, simple_scenario, simple_schedule):
        states = compute_period_states(simple_scenario, simple_schedule)
        broken = [
            s.model_copy(update={"blocks_completed": ["B1"]})
            if s.period == 0
            else s
            for s in states
        ]
        with pytest.raises(FinanceInputError, match="more than once"):
            calculate_metrics(simple_scenario, broken)

    def test_expenditure_without_completions_raises(self, simple_scenario):
        """Feasibility-related inputs are never fabricated: expenditure was
        recorded but no completion is -> makespan is indeterminate."""
        states = compute_period_states(simple_scenario, [make_item()])
        stripped = [s.model_copy(update={"blocks_completed": []}) for s in states]
        with pytest.raises(FinanceInputError, match="cannot derive makespan"):
            calculate_metrics(simple_scenario, stripped)


class TestFeasibilityRepresentation:
    def test_negative_balances_flow_into_metrics(self):
        scenario = make_scenario(initial_capital_inr=20_000_000)
        states = compute_period_states(scenario, [make_item()])
        metrics = calculate_metrics(scenario, states)

        assert metrics.min_cash_balance_inr == -20_000_000
        assert metrics.final_cash_balance_inr == 37_000_000

    def test_pending_revenue_after_horizon_reported(self):
        scenario = make_scenario()
        states = compute_period_states(
            scenario, [make_item(start_period=1, completion_period=5)]
        )
        metrics = calculate_metrics(scenario, states)

        assert metrics.realized_revenue_within_horizon_inr == 0
        assert metrics.pending_revenue_after_horizon_inr == 57_000_000

    def test_zero_revenue_plan(self):
        scenario = make_scenario(
            blocks=[
                make_block(configurations=[make_config("C1", sale_revenue_inr=0)]),
            ]
        )
        states = compute_period_states(scenario, [make_item()])
        metrics = calculate_metrics(scenario, states)

        assert metrics.realized_revenue_within_horizon_inr == 0
        assert metrics.pending_revenue_after_horizon_inr == 0
        assert metrics.final_cash_balance_inr == 60_000_000
