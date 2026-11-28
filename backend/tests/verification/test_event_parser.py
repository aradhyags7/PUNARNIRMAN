"""Tests for event reconstruction (app/verification/event_parser.py)."""

from __future__ import annotations

from app.schemas import ScheduleEventType
from app.verification import CANONICAL_EVENT_ORDER, parse_schedule_result

from .conftest import make_block, make_item, make_result, make_scenario


class TestSingleItemReconstruction:
    def test_eight_events_in_canonical_order(self, valid_scenario):
        events = parse_schedule_result(valid_scenario, make_result([make_item()]))

        assert [(e.period, e.event_type) for e in events] == [
            (0, ScheduleEventType.CONSTRUCTION_START),
            (0, ScheduleEventType.HOUSING_ALLOCATION),
            (0, ScheduleEventType.EXPENDITURE_DEDUCTION),
            (0, ScheduleEventType.CREW_RESERVATION),
            (4, ScheduleEventType.CONSTRUCTION_COMPLETION),
            (4, ScheduleEventType.CREW_RELEASE),
            (4, ScheduleEventType.HOUSING_CAPACITY_CREDIT),
            (5, ScheduleEventType.SALE_REVENUE_CREDIT),
        ]

    def test_canonical_order_indices(self, valid_scenario):
        events = parse_schedule_result(valid_scenario, make_result([make_item()]))
        for event in events:
            assert event.order_index == CANONICAL_EVENT_ORDER[event.event_type]

    def test_payloads_carry_scenario_values(self, valid_scenario):
        events = parse_schedule_result(valid_scenario, make_result([make_item()]))
        by_type = {e.event_type: e for e in events}

        assert by_type[ScheduleEventType.EXPENDITURE_DEDUCTION].amount_inr == 40_000_000
        assert by_type[ScheduleEventType.SALE_REVENUE_CREDIT].amount_inr == 57_000_000
        assert by_type[ScheduleEventType.SALE_REVENUE_CREDIT].period == 5  # 4 + lag 1
        assert (
            by_type[ScheduleEventType.HOUSING_ALLOCATION].housing.as_dict()
            == {"standard": 10, "accessible": 2, "livelihood": 1}
        )
        assert (
            by_type[ScheduleEventType.HOUSING_CAPACITY_CREDIT].housing.as_dict()
            == {"standard": 10, "accessible": 2, "livelihood": 1}
        )
        assert by_type[ScheduleEventType.CREW_RESERVATION].crew_count == 2
        assert by_type[ScheduleEventType.CREW_RELEASE].crew_count == 2

    def test_receipt_period_respects_lag(self):
        scenario = make_scenario(sale_revenue_lag_periods=2)
        events = parse_schedule_result(scenario, make_result([make_item()]))
        credit = next(
            e for e in events if e.event_type is ScheduleEventType.SALE_REVENUE_CREDIT
        )
        assert credit.period == 6  # completion 4 + lag 2


class TestMultiItemSorting:
    def test_events_sorted_by_period_then_step(self):
        scenario = make_scenario(
            blocks=[
                make_block("B1", households=(0, 0, 0)),
                make_block("B2", households=(0, 0, 0)),
            ]
        )
        result = make_result(
            [
                make_item("B1", "C1", start_period=0, completion_period=2),
                make_item("B2", "C2", start_period=1, completion_period=3),
            ]
        )
        # B2's config differs; give it its own configuration id so references
        # resolve (payload correctness is not what this test checks).
        scenario.blocks[1].configurations[0].configuration_id = "C2"

        events = parse_schedule_result(scenario, result)
        keys = [(e.period, e.order_index) for e in events]
        assert keys == sorted(keys)
        # Within period 2: completion events of B1 come before B2's start block.
        period2 = [e for e in events if e.period == 2]
        assert [e.order_index for e in period2] == sorted(e.order_index for e in period2)


class TestUnknownReferences:
    def test_unknown_block_yields_none_payloads(self, valid_scenario):
        events = parse_schedule_result(
            valid_scenario,
            make_result([make_item(block_id="BX")]),
        )
        assert len(events) == 8
        for event in events:
            assert event.block_id == "BX"
            assert event.amount_inr is None
            assert event.housing is None
            assert event.crew_count is None

    def test_unknown_configuration_yields_none_config_payloads(self, valid_scenario):
        """An unknown configuration leaves configuration-derived payloads
        (cost, revenue, crews, rehab capacity) empty; the block-derived
        displacement (HOUSING_ALLOCATION) stays known from the block."""
        events = parse_schedule_result(
            valid_scenario,
            make_result([make_item(configuration_id="CX")]),
        )
        for event in events:
            assert event.amount_inr is None
            assert event.crew_count is None
            if event.event_type is ScheduleEventType.HOUSING_ALLOCATION:
                assert event.housing is not None
            else:
                assert event.housing is None


class TestParserNeutrality:
    def test_empty_schedule_yields_no_events(self, valid_scenario):
        assert parse_schedule_result(valid_scenario, make_result([])) == []

    def test_parser_ignores_optimizer_status(self, valid_scenario):
        from app.schemas import SolverStatus

        optimal = parse_schedule_result(
            valid_scenario, make_result([make_item()], status=SolverStatus.OPTIMAL)
        )
        infeasible = parse_schedule_result(
            valid_scenario, make_result([make_item()], status=SolverStatus.INFEASIBLE)
        )
        assert [e.model_dump() for e in optimal] == [e.model_dump() for e in infeasible]

    def test_deterministic_output(self, valid_scenario):
        result = make_result(
            [make_item("B2", "C1", start_period=1, completion_period=3), make_item()]
        )
        first = [e.model_dump() for e in parse_schedule_result(valid_scenario, result)]
        second = [e.model_dump() for e in parse_schedule_result(valid_scenario, result)]
        assert first == second
