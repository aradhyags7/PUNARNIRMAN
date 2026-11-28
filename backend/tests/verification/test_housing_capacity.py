"""Tests for §4.2 housing cascade and §5 step-6 compatibility checks."""

from __future__ import annotations

from app.schemas import VerificationVerdict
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


def _check(report, check_id):
    return next(c for c in report.checks if c.check_id == check_id)


class TestCapacityCascadeAccepted:
    def test_starter_housing_covers_initial_displacement(
        self, valid_scenario, valid_result, valid_plan_id
    ):
        report = verify_schedule(valid_scenario, valid_result, valid_plan_id)
        assert report.verdict is VerificationVerdict.ACCEPTED
        assert _check(report, "housing_capacity_before_displacement").passed
        assert _check(report, "housing_compatibility_allocation").passed

    def test_completed_capacity_enables_later_displacement(self):
        """B1 completes at t=2 crediting rehab (10,2,1); B2 displaces the same
        households at t=2 using that capacity — cascade holds."""
        scenario = make_scenario(
            starter_housing=(0, 0, 0),
            blocks=[
                make_block(
                    "B1",
                    households=(0, 0, 0),
                    configurations=[make_config("C1", duration_periods=2)],
                ),
                make_block(
                    "B2",
                    households=(10, 2, 1),
                    configurations=[make_config("C2", duration_periods=2)],
                ),
            ],
        )
        result = make_result(
            [
                make_item("B1", "C1", start_period=0, completion_period=2),
                make_item("B2", "C2", start_period=2, completion_period=4),
            ]
        )
        report = verify_schedule(scenario, result, "PLAN_H")
        assert report.verdict is VerificationVerdict.ACCEPTED
        assert _check(report, "housing_capacity_before_displacement").passed


class TestDisplacementBeforeHousingReady:
    def test_rejected_when_starter_insufficient(self):
        """Adversarial #2: displacement before replacement housing is ready."""
        scenario = make_scenario(starter_housing=(0, 0, 0))
        report = verify_schedule(
            scenario, make_result([make_item()]), "PLAN_X"
        )
        assert report.verdict is VerificationVerdict.REJECTED
        check = _check(report, "housing_capacity_before_displacement")
        assert not check.passed
        assert 0 in check.periods
        assert "B1" in check.block_ids
        assert "10 standard" in (check.actual or "")
        explanation = check.explanation or ""
        assert "period 0" in explanation
        assert "10 standard" in explanation
        assert "0" in explanation  # available units

    def test_rejected_until_completion_credits_capacity(self):
        """B2 starts at t=1, but B1's capacity only arrives at t=2."""
        scenario = make_scenario(
            starter_housing=(0, 0, 0),
            blocks=[
                make_block(
                    "B1",
                    households=(0, 0, 0),
                    configurations=[make_config("C1", duration_periods=2)],
                ),
                make_block(
                    "B2",
                    households=(10, 2, 1),
                    configurations=[make_config("C2", duration_periods=2)],
                ),
            ],
        )
        result = make_result(
            [
                make_item("B1", "C1", start_period=0, completion_period=2),
                make_item("B2", "C2", start_period=1, completion_period=3),
            ]
        )
        report = verify_schedule(scenario, result, "PLAN_H")
        check = _check(report, "housing_capacity_before_displacement")
        assert not check.passed
        assert 1 in check.periods
        assert "B2" in check.block_ids

    def test_capacity_credited_exactly_at_completion_period(self, valid_scenario, valid_result):
        from app.verification import replay_schedule

        states = replay_schedule(valid_scenario, valid_result)
        # Rehab capacity (10,2,1) arrives at t=4, not before.
        assert states[3].housing_capacity.as_dict() == {
            "standard": 20, "accessible": 10, "livelihood": 5
        }
        assert states[4].housing_capacity.as_dict() == {
            "standard": 30, "accessible": 12, "livelihood": 6
        }


class TestCompatibilityPerCategory:
    def test_wrong_category_housing_rejected(self):
        """Adversarial #10: 5 accessible households displaced but only
        standard housing exists — incompatible, even though total units
        suffice."""
        scenario = make_scenario(
            starter_housing=(10, 0, 0),
            blocks=[make_block("B1", households=(0, 5, 0))],
        )
        report = verify_schedule(scenario, make_result([make_item()]), "PLAN_C")
        assert report.verdict is VerificationVerdict.REJECTED
        check = _check(report, "housing_compatibility_allocation")
        assert not check.passed
        explanation = check.explanation or ""
        assert "accessible" in explanation
        assert "5" in explanation
        assert "period 0" in explanation
        assert "B1" in check.block_ids

    def test_same_category_allocation_accepted(self):
        scenario = make_scenario(
            starter_housing=(0, 8, 0),
            blocks=[make_block("B1", households=(0, 5, 0))],
        )
        report = verify_schedule(scenario, make_result([make_item()]), "PLAN_C")
        assert report.verdict is VerificationVerdict.ACCEPTED

    def test_simultaneous_starts_share_the_same_vacancy(self):
        """Two blocks starting at t=0 together demand 20 standard units; the
        starter holds 20 — simultaneous allocation must consider both."""
        scenario = make_scenario(
            starter_housing=(20, 0, 0),
            blocks=[
                make_block(
                    "B1",
                    households=(10, 0, 0),
                    configurations=[make_config("C1", duration_periods=2)],
                ),
                make_block(
                    "B2",
                    households=(10, 0, 0),
                    configurations=[make_config("C1", duration_periods=2)],
                ),
            ],
        )
        result = make_result(
            [
                make_item("B1", "C1", start_period=0, completion_period=2),
                make_item("B2", "C1", start_period=0, completion_period=2),
            ]
        )
        report = verify_schedule(scenario, result, "PLAN_S")
        assert report.verdict is VerificationVerdict.ACCEPTED

    def test_simultaneous_starts_exceeding_vacancy_rejected(self):
        scenario = make_scenario(
            starter_housing=(15, 0, 0),
            blocks=[
                make_block(
                    "B1",
                    households=(10, 0, 0),
                    configurations=[make_config("C1", duration_periods=2)],
                ),
                make_block(
                    "B2",
                    households=(10, 0, 0),
                    configurations=[make_config("C1", duration_periods=2)],
                ),
            ],
        )
        result = make_result(
            [
                make_item("B1", "C1", start_period=0, completion_period=2),
                make_item("B2", "C1", start_period=0, completion_period=2),
            ]
        )
        report = verify_schedule(scenario, result, "PLAN_S")
        check = _check(report, "housing_compatibility_allocation")
        assert not check.passed
        assert "20 standard" in (check.actual or "")
        assert "15" in (check.actual or "")
