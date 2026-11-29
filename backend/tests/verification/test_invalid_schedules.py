"""Adversarial suite: ten deliberately invalid schedules, each rejected for
the correct reason, plus valid schedules that must pass.

The ten adversarial cases (task Step 6):

    1  two blocks scheduled more than permitted      -> crew_capacity_not_exceeded
    2  displacement before replacement housing ready -> housing_capacity_before_displacement
    3  insufficient temporary accommodation          -> reported not_applicable (model v1.0
                                                        defines no such capacity; cited decision)
    4  negative cash balance                         -> cash_balance_nonnegative
    5  invalid block id                              -> valid_block_references
    6  duplicate block scheduling                    -> no_duplicate_block_scheduling
    7  incorrect construction duration               -> construction_duration_matches_configuration
    8  revenue received too early                    -> revenue_receipt_timing
    9  missing schedule events                       -> required_blocks_exactly_once /
                                                        event_consistency
    10 invalid housing compatibility                 -> housing_compatibility_allocation
"""

from __future__ import annotations

import pytest

from app.schemas import LandStatus, ScheduleEventType, VerificationVerdict
from app.verification import parse_schedule_result, run_checks, verify_schedule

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


def _check_in(checks, check_id):
    return next(c for c in checks if c.check_id == check_id)


def test_restricted_land_start_is_rejected():
    restricted = make_block("R", required_redevelopment=False).model_copy(update={"land_status": LandStatus.RESTRICTED})
    scenario = make_scenario(blocks=[make_block(), restricted])
    report = verify_schedule(scenario, make_result([make_item(), make_item("R")]), "PLAN_RESTRICTED")
    check = _check(report, "scenario_land_eligibility")
    assert report.verdict is VerificationVerdict.REJECTED
    assert not check.passed and check.block_ids == ["R"] and check.periods == [0]


def test_final_rehabilitation_accounts_for_required_households():
    scenario = make_scenario(blocks=[make_block(), make_block("B2")])
    schedule = make_result([make_item(), make_item("B2")])
    events = parse_schedule_result(scenario, schedule)
    events = [event for event in events if event.block_id != "B2" or event.event_type != ScheduleEventType.HOUSING_ALLOCATION]
    checks = run_checks(scenario, events)
    assert _check_in(checks, "required_blocks_exactly_once").passed
    check = _check_in(checks, "final_rehabilitation_accounting")
    assert not check.passed and check.periods == [scenario.horizon_periods]


class TestAdversarialCrewCapacity:
    def test_two_blocks_exceeding_crew_limit_rejected(self):
        """Case 1: 2 blocks x 2 crews overlap against a limit of 3 crews."""
        scenario = make_scenario(
            max_parallel_crews=3,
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
        report = verify_schedule(scenario, result, "PLAN_CREW")
        assert report.verdict is VerificationVerdict.REJECTED
        check = _check(report, "crew_capacity_not_exceeded")
        assert not check.passed
        assert 0 in check.periods
        explanation = check.explanation or ""
        assert "4 construction crews" in explanation
        assert "at most 3" in explanation


class TestAdversarialDisplacementBeforeHousing:
    def test_displacement_before_replacement_housing_rejected(self):
        """Case 2: zero starter housing; B1 displaces at its start period."""
        scenario = make_scenario(starter_housing=(0, 0, 0))
        report = verify_schedule(scenario, make_result([make_item()]), "PLAN_EARLY")
        assert report.verdict is VerificationVerdict.REJECTED
        check = _check(report, "housing_capacity_before_displacement")
        assert not check.passed
        assert 0 in check.periods
        assert "B1" in check.block_ids
        explanation = check.explanation or ""
        assert "cannot begin displacement in period 0" in explanation
        assert "10 standard" in explanation


class TestAdversarialTemporaryAccommodation:
    def test_temp_accommodation_reported_not_applicable(self):
        """Case 3: the frozen model defines no temporary accommodation
        capacity, so the verifier never invents one. A valid schedule passes
        and the check is reported as not_applicable with the cited team
        decision needed to add the parameter."""
        scenario = make_scenario()
        report = verify_schedule(scenario, make_result([make_item()]), "PLAN_TEMP")
        assert report.verdict is VerificationVerdict.ACCEPTED
        check = _check(report, "temporary_accommodation_capacity")
        assert check.passed is True
        assert check.applicability == "not_applicable"
        assert check.severity == "info"
        assert check.constraint_ref == "not_defined_in_model_v1.0"
        explanation = check.explanation or ""
        assert "mathematical_model.md v1.0" in explanation
        assert "temporary/transit accommodation capacity" in explanation


class TestAdversarialNegativeCash:
    def test_negative_cash_balance_rejected(self):
        """Case 4: 150M upfront cost against 100M capital."""
        scenario = make_scenario(
            blocks=[make_block(configurations=[make_config(total_cost_inr=150_000_000)])]
        )
        report = verify_schedule(scenario, make_result([make_item()]), "PLAN_CASH")
        assert report.verdict is VerificationVerdict.REJECTED
        check = _check(report, "cash_balance_nonnegative")
        assert not check.passed
        assert 0 in check.periods
        explanation = check.explanation or ""
        assert "-50,000,000 INR" in explanation
        assert "0 INR" in explanation
        assert "period 0" in explanation


class TestAdversarialInvalidBlockId:
    def test_unknown_block_id_rejected(self):
        """Case 5: the schedule references a block the scenario never defines."""
        scenario = make_scenario()
        report = verify_schedule(
            scenario, make_result([make_item(block_id="BX")]), "PLAN_REF"
        )
        assert report.verdict is VerificationVerdict.REJECTED
        check = _check(report, "valid_block_references")
        assert not check.passed
        assert "BX" in check.block_ids
        assert "BX" in (check.explanation or "")


class TestAdversarialDuplicateScheduling:
    def test_duplicate_block_scheduling_rejected(self):
        """Case 6: B1 is scheduled twice."""
        scenario = make_scenario()
        result = make_result(
            [
                make_item("B1", "C1", start_period=0, completion_period=4),
                make_item("B1", "C1", start_period=1, completion_period=5),
            ]
        )
        report = verify_schedule(scenario, result, "PLAN_DUP")
        assert report.verdict is VerificationVerdict.REJECTED
        check = _check(report, "no_duplicate_block_scheduling")
        assert not check.passed
        assert "B1" in check.block_ids
        assert "2 times" in (check.actual or "")


class TestAdversarialIncorrectDuration:
    def test_incorrect_construction_duration_rejected(self):
        """Case 7: completion at 5 while the configuration requires duration 4
        (completion at 4). This is the ONLY violated constraint."""
        scenario = make_scenario()
        report = verify_schedule(
            scenario,
            make_result([make_item(start_period=0, completion_period=5)]),
            "PLAN_DUR",
        )
        assert report.verdict is VerificationVerdict.REJECTED
        assert _failed_ids(report) == {"construction_duration_matches_configuration"}
        check = _check(report, "construction_duration_matches_configuration")
        assert not check.passed
        assert "requires 4" in (check.actual or "")


class TestAdversarialRevenueTooEarly:
    def test_revenue_credited_before_approved_receipt_period(self):
        """Case 8: the sale revenue credit is moved to period 2 although the
        approved receipt period is completion (4) + lag (1) = 5. The verifier
        operates on the reconstructed event stream, so the tampered credit is
        detected as the ONLY violated constraint."""
        scenario = make_scenario()
        events = parse_schedule_result(scenario, make_result([make_item()]))
        for event in events:
            if event.event_type is ScheduleEventType.SALE_REVENUE_CREDIT:
                event.period = 2  # tampered: approved receipt period is 5
        checks = run_checks(scenario, events)
        failed = {c.check_id for c in checks if not c.passed}
        assert failed == {"revenue_receipt_timing"}
        check = _check_in(checks, "revenue_receipt_timing")
        assert 2 in check.periods
        explanation = check.explanation or ""
        assert "credited in period 2" in explanation
        assert "approved receipt period 5" in explanation


class TestAdversarialMissingEvents:
    def test_missing_required_block_rejected(self):
        """An empty schedule misses the required block and its rehousing."""
        scenario = make_scenario()
        report = verify_schedule(scenario, make_result([]), "PLAN_MISS")
        assert report.verdict is VerificationVerdict.REJECTED
        assert _failed_ids(report) == {"required_blocks_exactly_once", "final_rehabilitation_accounting"}
        check = _check(report, "required_blocks_exactly_once")
        assert "B1" in (check.actual or "")

    def test_start_without_completion_rejected(self):
        """Case 9 (second form): B1 starts but its completion-dependent events
        (completion, crew release, capacity credit, revenue credit) are all
        missing. This is the ONLY violated constraint."""
        scenario = make_scenario()
        events = parse_schedule_result(scenario, make_result([make_item()]))
        drop = {
            ScheduleEventType.CONSTRUCTION_COMPLETION,
            ScheduleEventType.CREW_RELEASE,
            ScheduleEventType.HOUSING_CAPACITY_CREDIT,
            ScheduleEventType.SALE_REVENUE_CREDIT,
        }
        kept = [e for e in events if e.event_type not in drop]
        checks = run_checks(scenario, kept)
        failed = {c.check_id for c in checks if not c.passed}
        assert failed == {"event_consistency"}
        check = _check_in(checks, "event_consistency")
        assert "starts construction but never completes" in (check.actual or "")
        assert "B1" in check.block_ids


class TestAdversarialInvalidCompatibility:
    def test_wrong_category_housing_rejected(self):
        """Case 10: 5 accessible households are displaced but only standard
        starter housing exists — the allocation is incompatible."""
        scenario = make_scenario(
            starter_housing=(10, 0, 0),
            blocks=[make_block("B1", households=(0, 5, 0))],
        )
        report = verify_schedule(scenario, make_result([make_item()]), "PLAN_COMP")
        assert report.verdict is VerificationVerdict.REJECTED
        check = _check(report, "housing_compatibility_allocation")
        assert not check.passed
        assert "B1" in check.block_ids
        assert 0 in check.periods
        explanation = check.explanation or ""
        assert "accessible" in explanation
        assert "5" in explanation


class TestValidSchedulesStillAccepted:
    @pytest.mark.parametrize(
        "scenario, schedule",
        [
            # Single block with default configuration.
            (
                make_scenario(),
                [make_item("B1", "C1", start_period=0, completion_period=4)],
            ),
            # Sequential phases reuse capacity released by the first block.
            (
                make_scenario(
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
                ),
                [
                    make_item("B1", "C1", start_period=0, completion_period=2),
                    make_item("B2", "C2", start_period=2, completion_period=4),
                ],
            ),
            # Parallel blocks within the crew limit.
            (
                make_scenario(
                    blocks=[
                        make_block("B1", households=(10, 0, 0)),
                        make_block("B2", households=(10, 0, 0)),
                    ]
                ),
                [
                    make_item("B1", "C1", start_period=0, completion_period=4),
                    make_item("B2", "C1", start_period=0, completion_period=4),
                ],
            ),
        ],
    )
    def test_valid_schedules_accepted(self, scenario, schedule):
        report = verify_schedule(scenario, make_result(schedule), "PLAN_OK")
        assert report.verdict is VerificationVerdict.ACCEPTED
        assert _failed_ids(report) == set()
        assert report.discrepancies == []
