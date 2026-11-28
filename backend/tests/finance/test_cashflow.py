"""Tests for the cash-flow engine (app/finance/cashflow.py)."""

from __future__ import annotations

from app.finance import compute_period_states

from .conftest import make_block, make_config, make_item, make_scenario


class TestCashFlowIdentity:
    def test_closing_reconciles_with_period_transactions(self, simple_scenario, simple_schedule):
        states = compute_period_states(simple_scenario, simple_schedule)

        for state in states:
            assert (
                state.cash_balance_inr
                == state.opening_cash_balance_inr
                + state.capital_inflow_inr
                + state.sale_revenue_inr
                - state.construction_expenditure_inr
            )

    def test_opening_chains_to_previous_closing(self, simple_scenario, simple_schedule):
        states = compute_period_states(simple_scenario, simple_schedule)

        for prev, curr in zip(states, states[1:]):
            assert curr.opening_cash_balance_inr == prev.cash_balance_inr

    def test_initial_capital_lands_in_period_zero_only(self, simple_scenario, simple_schedule):
        states = compute_period_states(simple_scenario, simple_schedule)

        assert states[0].capital_inflow_inr == 100_000_000
        assert all(s.capital_inflow_inr == 0 for s in states[1:])


class TestSimpleTrajectory:
    def test_one_block_trajectory(self, simple_scenario, simple_schedule):
        """B1: start 0 (pay 40M), complete 4, receipt 5 (57M)."""
        states = compute_period_states(simple_scenario, simple_schedule)

        expected_closing = [60_000_000] * 5 + [117_000_000]
        assert [s.cash_balance_inr for s in states] == expected_closing

        expected_opening = [0, 60_000_000, 60_000_000, 60_000_000, 60_000_000, 60_000_000]
        assert [s.opening_cash_balance_inr for s in states] == expected_opening

    def test_revenue_arrives_after_construction_completion(self, simple_scenario, simple_schedule):
        states = compute_period_states(simple_scenario, simple_schedule)

        # Completion at 4; revenue recognized at 4, received at 5.
        assert states[4].revenue_recognized_inr == 57_000_000
        assert states[4].sale_revenue_inr == 0
        assert states[5].sale_revenue_inr == 57_000_000
        assert states[4].blocks_completed == ["B1"]
        assert states[5].blocks_completed == []

    def test_credits_before_debits_within_period(self):
        """A receipt and another block's start in the same period:
        revenue is credited before expenditure is deducted (period 3)."""
        scenario = make_scenario(
            blocks=[
                make_block(
                    "B1",
                    configurations=[make_config("C1", total_cost_inr=10_000_000, sale_revenue_inr=15_000_000)],
                ),
                make_block(
                    "B2",
                    configurations=[make_config("C2", total_cost_inr=60_000_000, sale_revenue_inr=80_000_000)],
                ),
            ]
        )
        schedule = [
            make_item("B1", "C1", start_period=0, completion_period=2),
            make_item("B2", "C2", start_period=3, completion_period=5),
        ]
        states = compute_period_states(scenario, schedule)

        # Period 3: opening 90M, +15M receipt (B1, completion 2 + lag 1),
        # -60M expenditure (B2 start) -> 45M closing.
        assert states[3].opening_cash_balance_inr == 90_000_000
        assert states[3].sale_revenue_inr == 15_000_000
        assert states[3].construction_expenditure_inr == 60_000_000
        assert states[3].cash_balance_inr == 45_000_000


class TestFeasibilityTrajectories:
    def test_cash_positive_throughout(self, simple_scenario, simple_schedule):
        states = compute_period_states(simple_scenario, simple_schedule)

        assert all(s.cash_balance_inr >= 0 for s in states)

    def test_temporarily_cash_negative_plan_is_preserved(self):
        """Insufficient capital: trajectory goes negative and is NOT clamped."""
        scenario = make_scenario(initial_capital_inr=20_000_000)
        states = compute_period_states(scenario, [make_item()])

        # Period 0: 0 + 20M + 0 - 40M = -20M; recovers to 37M after receipt.
        assert states[0].cash_balance_inr == -20_000_000
        assert states[5].cash_balance_inr == 37_000_000

    def test_insufficient_initial_capital_creates_deficit(self):
        scenario = make_scenario(initial_capital_inr=20_000_000)
        states = compute_period_states(scenario, [make_item()])

        min_cash = min(s.cash_balance_inr for s in states)
        min_cash = min(min_cash, states[0].opening_cash_balance_inr + states[0].capital_inflow_inr)
        assert min_cash == -20_000_000

    def test_multiple_simultaneous_expenditures(self):
        scenario = make_scenario(
            initial_capital_inr=100_000_000,
            blocks=[
                make_block(
                    "B1",
                    configurations=[make_config("C1", total_cost_inr=30_000_000, sale_revenue_inr=0)],
                ),
                make_block(
                    "B2",
                    configurations=[make_config("C2", total_cost_inr=20_000_000, sale_revenue_inr=0)],
                ),
            ],
        )
        schedule = [
            make_item("B1", "C1", start_period=0, completion_period=3),
            make_item("B2", "C2", start_period=0, completion_period=2),
        ]
        states = compute_period_states(scenario, schedule)

        assert states[0].construction_expenditure_inr == 50_000_000
        assert states[0].cash_balance_inr == 50_000_000


class TestPeriodStateEnrichment:
    def test_pending_revenue_recorded_per_period(self, simple_scenario, simple_schedule):
        states = compute_period_states(simple_scenario, simple_schedule)

        # Receipt at 5 -> pending 57M until end of period 4, 0 afterwards.
        assert [s.pending_revenue_inr for s in states] == [57_000_000] * 5 + [0]

    def test_livelihood_penalty_accrues_at_start(self):
        scenario = make_scenario(
            blocks=[
                make_block(
                    configurations=[
                        make_config("C1", livelihood_penalty=7),
                    ]
                )
            ]
        )
        states = compute_period_states(scenario, [make_item(start_period=1, completion_period=5)])

        assert states[1].livelihood_penalty_inr == 7
        assert sum(s.livelihood_penalty_inr for s in states) == 7

    def test_available_crews_recorded(self, simple_scenario, simple_schedule):
        states = compute_period_states(simple_scenario, simple_schedule)

        assert all(s.available_crews == 4 for s in states)

    def test_periods_are_contiguous_and_complete(self, simple_scenario, simple_schedule):
        states = compute_period_states(simple_scenario, simple_schedule)

        assert len(states) == 6
        assert [s.period for s in states] == list(range(6))
