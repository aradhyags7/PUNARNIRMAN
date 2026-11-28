"""Tests for schedule validity: valid schedules accepted, structural
violations rejected for the correct reason."""

from __future__ import annotations

import pytest

from app.schemas import SolverStatus, VerificationVerdict
from app.verification import verify_schedule

from .conftest import (
    make_block,
    make_config,
    make_item,
    make_result,
    make_scenario,
)


def _failed_ids(report) -> set[str]:
    return {c.check_id for c in report.checks if not c.passed}


class TestValidSchedulesAccepted:
    def test_one_block_valid_schedule(self, valid_scenario, valid_result, valid_plan_id):
        report = verify_schedule(valid_scenario, valid_result, valid_plan_id)
        assert report.verdict is VerificationVerdict.ACCEPTED
        assert not _failed_ids(report)
        assert report.discrepancies == []
        assert report.solver_claimed_status is SolverStatus.OPTIMAL
        assert len(report.period_states) == valid_scenario.horizon_periods + 1

    def test_multi_phase_sequential(self):
        scenario = make_scenario(
            blocks=[
                make_block(
                    "B1",
                    households=(0, 0, 0),
                    configurations=[make_config("C1", duration_periods=3)],
                ),
                make_block(
                    "B2",
                    households=(0, 0, 0),
                    configurations=[make_config("C2", duration_periods=3)],
                ),
            ]
        )
        result = make_result(
            [
                make_item("B1", "C1", start_period=0, completion_period=3),
                make_item("B2", "C2", start_period=3, completion_period=6),
            ]
        )
        report = verify_schedule(scenario, result, "PLAN_SEQ")
        assert report.verdict is VerificationVerdict.ACCEPTED
        assert not _failed_ids(report)

    def test_parallel_within_crew_capacity(self):
        scenario = make_scenario(
            max_parallel_crews=4,
            blocks=[
                make_block("B1", households=(10, 0, 0)),
                make_block("B2", households=(10, 0, 0)),
            ],
        )
        result = make_result(
            [
                make_item("B1", "C1", start_period=0, completion_period=4),
                make_item("B2", "C1", start_period=0, completion_period=4),
            ]
        )
        report = verify_schedule(scenario, result, "PLAN_PAR")
        assert report.verdict is VerificationVerdict.ACCEPTED

    def test_revenue_due_at_terminal_period_contributes_to_final_cash(self):
        scenario = make_scenario(
            blocks=[make_block(configurations=[make_config(duration_periods=5)])]
        )
        result = make_result([make_item(start_period=0, completion_period=5)])
        report = verify_schedule(scenario, result, "PLAN_PEND")
        assert report.verdict is VerificationVerdict.ACCEPTED
        assert report.financial_summary.pending_revenue_after_horizon_inr == 0
        assert report.financial_summary.realized_revenue_within_horizon_inr == 57_000_000
        assert report.financial_summary.final_cash_balance_inr == 117_000_000
        assert report.period_states[-1].cash_balance_inr == 117_000_000

    def test_zero_lag_valid(self):
        scenario = make_scenario(sale_revenue_lag_periods=0)
        report = verify_schedule(scenario, make_result([make_item()]), "PLAN_L0")
        assert report.verdict is VerificationVerdict.ACCEPTED


class TestStructuralViolations:
    def test_unknown_block_id_rejected(self, valid_scenario):
        """Adversarial #5: invalid block id."""
        report = verify_schedule(
            valid_scenario,
            make_result([make_item(block_id="BX")]),
            "PLAN_REF",
        )
        assert report.verdict is VerificationVerdict.REJECTED
        failed = _failed_ids(report)
        assert "valid_block_references" in failed

    def test_unknown_configuration_id_rejected(self, valid_scenario):
        report = verify_schedule(
            valid_scenario,
            make_result([make_item(configuration_id="CX")]),
            "PLAN_REF",
        )
        assert report.verdict is VerificationVerdict.REJECTED
        assert "valid_configuration_references" in _failed_ids(report)

    def test_incorrect_duration_rejected(self, valid_scenario):
        """Adversarial #7: completion does not match start + duration."""
        report = verify_schedule(
            valid_scenario,
            make_result([make_item(start_period=0, completion_period=5)]),
            "PLAN_DUR",
        )
        assert report.verdict is VerificationVerdict.REJECTED
        check = next(
            c for c in report.checks
            if c.check_id == "construction_duration_matches_configuration"
        )
        assert not check.passed
        assert "requires 4" in (check.actual or "")

    def test_completion_beyond_horizon_rejected(self, valid_scenario):
        report = verify_schedule(
            valid_scenario,
            make_result([make_item(start_period=0, completion_period=7)]),
            "PLAN_HZ",
        )
        assert report.verdict is VerificationVerdict.REJECTED
        assert "construction_completes_within_horizon" in _failed_ids(report)

    def test_non_required_block_scheduled_rejected(self):
        scenario = make_scenario(
            blocks=[
                make_block("B1", required_redevelopment=True),
                make_block("B2", required_redevelopment=False),
            ]
        )
        result = make_result(
            [
                make_item("B1", "C1", start_period=0, completion_period=4),
                make_item("B2", "C1", start_period=1, completion_period=3),
            ]
        )
        report = verify_schedule(scenario, result, "PLAN_EXTRA")
        assert report.verdict is VerificationVerdict.REJECTED
        check = next(
            c for c in report.checks if c.check_id == "required_blocks_exactly_once"
        )
        assert not check.passed
        assert "B2" in (check.actual or "")

    def test_missing_required_block_rejected(self, valid_scenario):
        """Adversarial #9 (first form): a required block has no schedule."""
        report = verify_schedule(valid_scenario, make_result([]), "PLAN_MISS")
        assert report.verdict is VerificationVerdict.REJECTED
        check = next(
            c for c in report.checks if c.check_id == "required_blocks_exactly_once"
        )
        assert not check.passed
        assert "B1" in (check.actual or "")

    def test_duplicate_scheduling_rejected(self, valid_scenario):
        """Adversarial #6: the same block scheduled twice."""
        result = make_result(
            [
                make_item("B1", "C1", start_period=0, completion_period=4),
                make_item("B1", "C1", start_period=1, completion_period=5),
            ]
        )
        report = verify_schedule(valid_scenario, result, "PLAN_DUP")
        assert report.verdict is VerificationVerdict.REJECTED
        check = next(
            c for c in report.checks if c.check_id == "no_duplicate_block_scheduling"
        )
        assert not check.passed
        assert "2 times" in (check.actual or "")

    def test_scenario_id_mismatch_rejected(self, valid_scenario):
        result = make_result([make_item()], scenario_id="OTHER_SCENARIO")
        report = verify_schedule(valid_scenario, result, "PLAN_ID")
        assert report.verdict is VerificationVerdict.REJECTED
        check = next(
            c for c in report.checks if c.check_id == "scenario_identity_matches"
        )
        assert not check.passed
        assert "OTHER_SCENARIO" in (check.explanation or "")
