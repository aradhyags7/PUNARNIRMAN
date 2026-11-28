"""Tests for §4.4 financial consistency and the verifier's financial summary."""

from __future__ import annotations

from app.schemas import ScheduleEventType, VerificationVerdict
from app.verification import (
    parse_schedule_result,
    replay_schedule,
    run_checks,
    verify_schedule,
)

from .conftest import (
    make_block,
    make_config,
    make_item,
    make_result,
    make_scenario,
)


def _check(report, check_id):
    return next(c for c in report.checks if c.check_id == check_id)


class TestCashConstraint:
    def test_cash_positive_plan_passes(self, valid_scenario, valid_result, valid_plan_id):
        report = verify_schedule(valid_scenario, valid_result, valid_plan_id)
        assert _check(report, "cash_balance_nonnegative").passed
        assert report.financial_summary.cash_nonnegative_all_periods is True

    def test_negative_cash_rejected_with_exact_numbers(self):
        """Adversarial #4: expenditure exceeds available capital."""
        scenario = make_scenario(
            blocks=[make_block(configurations=[make_config(total_cost_inr=150_000_000)])]
        )
        report = verify_schedule(scenario, make_result([make_item()]), "PLAN_CASH")
        assert report.verdict is VerificationVerdict.REJECTED
        check = _check(report, "cash_balance_nonnegative")
        assert not check.passed
        assert 0 in check.periods
        explanation = check.explanation or ""
        assert "period 0" in explanation
        assert "-50,000,000 INR" in explanation
        assert "0 INR" in explanation  # the approved minimum

    def test_temporarily_negative_plan_rejected(self):
        """Cash dips below zero mid-horizon before revenue arrives."""
        scenario = make_scenario(
            initial_capital_inr=50_000_000,
            blocks=[make_block(configurations=[make_config(total_cost_inr=80_000_000)])],
        )
        report = verify_schedule(scenario, make_result([make_item()]), "PLAN_CASH")
        check = _check(report, "cash_balance_nonnegative")
        assert not check.passed
        assert 0 in check.periods
        # Revenue (57M) arrives at t=5 and cannot rescue the deficit at t=0.
        assert report.financial_summary.final_cash_balance_inr == 27_000_000


class TestRevenueTiming:
    def test_normal_lag_passes(self, valid_scenario, valid_result, valid_plan_id):
        report = verify_schedule(valid_scenario, valid_result, valid_plan_id)
        assert _check(report, "revenue_receipt_timing").passed

    def test_revenue_credited_too_early_rejected(self, valid_scenario):
        """Adversarial #8: revenue credited before its approved receipt period."""
        events = parse_schedule_result(valid_scenario, make_result([make_item()]))
        for event in events:
            if event.event_type is ScheduleEventType.SALE_REVENUE_CREDIT:
                event.period = 2  # approved receipt period is 5
        checks = run_checks(valid_scenario, events)
        check = next(c for c in checks if c.check_id == "revenue_receipt_timing")
        assert not check.passed
        assert 2 in check.periods
        explanation = check.explanation or ""
        assert "credited in period 2" in explanation
        assert "approved receipt period 5" in explanation

    def test_revenue_credited_too_late_rejected(self, valid_scenario):
        events = parse_schedule_result(valid_scenario, make_result([make_item()]))
        for event in events:
            if event.event_type is ScheduleEventType.SALE_REVENUE_CREDIT:
                event.period = 3  # approved receipt period is 5
        checks = run_checks(valid_scenario, events)
        check = next(c for c in checks if c.check_id == "revenue_receipt_timing")
        assert not check.passed

    def test_wrong_revenue_amount_rejected(self, valid_scenario):
        events = parse_schedule_result(valid_scenario, make_result([make_item()]))
        for event in events:
            if event.event_type is ScheduleEventType.SALE_REVENUE_CREDIT:
                event.amount_inr = 1  # configuration revenue is 57,000,000
        checks = run_checks(valid_scenario, events)
        check = next(c for c in checks if c.check_id == "revenue_receipt_timing")
        assert not check.passed
        assert "57,000,000" in (check.actual or "")


class TestPendingRevenueNeverFinancesConstruction:
    def test_receipt_beyond_horizon_never_credited(self):
        scenario = make_scenario(
            blocks=[make_block(configurations=[make_config(duration_periods=6)])]
        )
        report = verify_schedule(
            scenario,
            make_result([make_item(start_period=0, completion_period=6)]),
            "PLAN_PEND",
        )
        assert report.verdict is VerificationVerdict.ACCEPTED
        summary = report.financial_summary
        assert summary.total_projected_revenue_inr == 57_000_000
        assert summary.realized_revenue_within_horizon_inr == 0
        assert summary.pending_revenue_after_horizon_inr == 57_000_000
        assert summary.final_cash_balance_inr == 60_000_000


class TestFinancialSummary:
    def test_summary_matches_hand_computed_values(
        self, valid_scenario, valid_result, valid_plan_id
    ):
        report = verify_schedule(valid_scenario, valid_result, valid_plan_id)
        summary = report.financial_summary
        assert summary.initial_capital_inr == 100_000_000
        assert summary.total_cost_inr == 40_000_000
        assert summary.total_projected_revenue_inr == 57_000_000
        assert summary.realized_revenue_within_horizon_inr == 57_000_000
        assert summary.pending_revenue_after_horizon_inr == 0
        assert summary.final_cash_balance_inr == 117_000_000
        assert summary.min_cash_balance_inr == 60_000_000
        assert summary.cash_nonnegative_all_periods is True

    def test_min_cash_includes_initial_capital(self):
        """With zero-cost construction the trajectory never dips below K_0 —
        the approved min-cash semantics must still return K_0."""
        scenario = make_scenario(
            blocks=[
                make_block(
                    "B1",
                    households=(0, 0, 0),
                    configurations=[
                        make_config(
                            total_cost_inr=0,
                            sale_revenue_inr=10_000_000,
                            rehab_capacity=(0, 0, 0),
                        )
                    ],
                )
            ]
        )
        report = verify_schedule(scenario, make_result([make_item()]), "PLAN_MIN")
        assert report.financial_summary.min_cash_balance_inr == 100_000_000

    def test_replay_matches_finance_engine_columns(self):
        """Two independent Shrikar-owned reconstructions (finance engine and
        verification replay) must agree on every financial column."""
        from app.finance import compute_period_states

        cases = [
            (make_scenario(), [make_item()]),
            (
                make_scenario(sale_revenue_lag_periods=2),
                [make_item(start_period=1, completion_period=5)],
            ),
            (
                make_scenario(
                    blocks=[
                        make_block("B1", households=(0, 0, 0)),
                        make_block("B2", households=(0, 0, 0)),
                    ]
                ),
                [
                    make_item("B1", "C1", start_period=0, completion_period=2),
                    make_item("B2", "C1", start_period=2, completion_period=4),
                ],
            ),
        ]
        for scenario, schedule in cases:
            finance_states = compute_period_states(scenario, schedule)
            replay_states = replay_schedule(scenario, make_result(schedule))
            assert len(finance_states) == len(replay_states)
            for finance_state, replay_state in zip(finance_states, replay_states):
                assert finance_state.opening_cash_balance_inr == replay_state.opening_cash_balance_inr
                assert finance_state.capital_inflow_inr == replay_state.capital_inflow_inr
                assert finance_state.cash_balance_inr == replay_state.cash_balance_inr
                assert finance_state.construction_expenditure_inr == replay_state.construction_expenditure_inr
                assert finance_state.sale_revenue_inr == replay_state.sale_revenue_inr
                assert finance_state.revenue_recognized_inr == replay_state.revenue_recognized_inr
                assert finance_state.pending_revenue_inr == replay_state.pending_revenue_inr
                assert finance_state.livelihood_penalty_inr == replay_state.livelihood_penalty_inr
                assert finance_state.blocks_completed == replay_state.blocks_completed


class TestDeterminism:
    def test_verification_is_reproducible(self, valid_scenario, valid_result):
        first = verify_schedule(valid_scenario, valid_result, "PLAN_D1")
        second = verify_schedule(valid_scenario, valid_result, "PLAN_D1")
        assert first.model_dump() == second.model_dump()
