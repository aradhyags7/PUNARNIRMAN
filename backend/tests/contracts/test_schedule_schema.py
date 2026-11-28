"""ScheduleResult / ScheduleEvent schema tests.

``ScheduleResult`` mirrors Aradhya's frozen contract exactly; drift tests
against the vendored optimizer snapshot live in ``test_serialization.py``.
"""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.schemas import (
    ScheduleEvent,
    ScheduleEventType,
    ScheduleResult,
    SolverStatus,
    coerce_schedule_result,
)


def make_schedule_result() -> dict:
    return {
        "schema_version": "1.0",
        "scenario_id": "SYNTH_BENCH_10_S42",
        "status": "OPTIMAL",
        "preset": "balanced",
        "solver_runtime_ms": 6.54,
        "objective_value": 1800000.0,
        "best_objective_bound": 1800000.0,
        "schedule": [
            {
                "block_id": "B001",
                "configuration_id": "B001_STD",
                "start_period": 0,
                "completion_period": 4,
            }
        ],
        "diagnostics": None,
    }


class TestValidAcceptance:
    def test_minimal_valid_result(self):
        result = ScheduleResult.model_validate(
            {"scenario_id": "S1", "status": "OPTIMAL"}
        )
        assert result.preset == "balanced"
        assert result.schedule == []
        assert result.diagnostics is None

    def test_full_valid_result_round_trip(self):
        raw = make_schedule_result()
        result = ScheduleResult.model_validate(raw)
        assert result.model_dump() == raw

    def test_all_solver_statuses_accepted(self):
        for status in ("OPTIMAL", "FEASIBLE", "INFEASIBLE", "UNKNOWN",
                       "MODEL_INVALID", "ERROR"):
            result = ScheduleResult.model_validate({"scenario_id": "S1", "status": status})
            assert result.status is SolverStatus(status)

    def test_diagnostics_union_forms(self):
        # 1) structured DiagnosticsResult
        structured = make_schedule_result()
        structured["diagnostics"] = {
            "status": "OPTIMAL",
            "summary": "ok",
            "additional_starter_housing": None,
            "starter_housing_status": "sufficient",
            "additional_initial_capital_inr": None,
            "capital_status": "sufficient",
            "explanations": [],
            "checks": [],
            "solver_runtime_ms": 6.54,
        }
        result = ScheduleResult.model_validate(structured)
        assert result.diagnostics is not None
        # Smart union: a dict matching DiagnosticsResult becomes the structured model.
        assert result.diagnostics.status == "OPTIMAL"

        # 2) loose dict (frozen contract allows dict[str, Any])
        loose = make_schedule_result()
        loose["diagnostics"] = {"any": "shape"}
        result = ScheduleResult.model_validate(loose)
        assert result.diagnostics == {"any": "shape"}

        # 3) None
        result = ScheduleResult.model_validate(make_schedule_result())
        assert result.diagnostics is None

    def test_coerce_from_other_pydantic_model(self):
        result = ScheduleResult.model_validate(make_schedule_result())
        result.set_solver_metadata(seed=42)
        coerced = coerce_schedule_result(result)
        assert coerced.solver_metadata == {"seed": 42}

    def test_solver_metadata_is_not_serialized(self):
        result = ScheduleResult.model_validate(make_schedule_result())
        result.set_solver_metadata(parent_plan_id="P1")
        dumped = result.model_dump()
        assert "_solver_metadata" not in dumped
        assert "solver_metadata" not in dumped


class TestInvalidValues:
    def test_invalid_status_rejected(self):
        with pytest.raises(ValidationError):
            ScheduleResult.model_validate({"scenario_id": "S1", "status": "GOOD_ENOUGH"})

    @pytest.mark.parametrize("preset", ["cost", "time"])
    def test_frontend_preset_values_rejected(self, preset):
        """Documents the known disagreement: the frontend sends 'cost'/'time',
        which the frozen optimizer contract rejects."""
        with pytest.raises(ValidationError):
            ScheduleResult.model_validate(
                {"scenario_id": "S1", "status": "OPTIMAL", "preset": preset}
            )

    def test_negative_start_period_rejected(self):
        raw = make_schedule_result()
        raw["schedule"][0]["start_period"] = -1
        with pytest.raises(ValidationError):
            ScheduleResult.model_validate(raw)

    def test_zero_completion_period_rejected(self):
        raw = make_schedule_result()
        raw["schedule"][0]["completion_period"] = 0
        with pytest.raises(ValidationError):
            ScheduleResult.model_validate(raw)

    def test_extra_field_rejected(self):
        raw = make_schedule_result()
        raw["wallclock_seconds"] = 99
        with pytest.raises(ValidationError):
            ScheduleResult.model_validate(raw)

    def test_missing_scenario_id_rejected(self):
        with pytest.raises(ValidationError):
            ScheduleResult.model_validate({"status": "OPTIMAL"})

    def test_missing_status_rejected(self):
        with pytest.raises(ValidationError):
            ScheduleResult.model_validate({"scenario_id": "S1"})


class TestScheduleEvent:
    def test_every_event_type_accepted(self):
        for event_type in ScheduleEventType:
            event = ScheduleEvent.model_validate(
                {"period": 0, "order_index": 1, "event_type": event_type.value}
            )
            assert event.event_type is event_type

    def test_event_ordering_fields(self):
        event = ScheduleEvent.model_validate(
            {
                "period": 3,
                "order_index": 7,
                "event_type": "expenditure_deduction",
                "block_id": "B001",
                "configuration_id": "B001_STD",
                "amount_inr": 42_000_000,
            }
        )
        assert event.amount_inr == 42_000_000
        assert event.housing is None

    def test_housing_event(self):
        event = ScheduleEvent.model_validate(
            {
                "period": 2,
                "order_index": 3,
                "event_type": "housing_capacity_credit",
                "housing": {"standard": 72, "accessible": 4, "livelihood": 2},
            }
        )
        assert event.housing.standard == 72

    def test_negative_period_rejected(self):
        with pytest.raises(ValidationError):
            ScheduleEvent.model_validate(
                {"period": -1, "order_index": 0, "event_type": "construction_start"}
            )

    def test_negative_amount_rejected(self):
        with pytest.raises(ValidationError):
            ScheduleEvent.model_validate(
                {
                    "period": 0,
                    "order_index": 7,
                    "event_type": "expenditure_deduction",
                    "amount_inr": -5,
                }
            )

    def test_unknown_event_type_rejected(self):
        with pytest.raises(ValidationError):
            ScheduleEvent.model_validate(
                {"period": 0, "order_index": 0, "event_type": "lunch_break"}
            )

    def test_extra_field_rejected(self):
        with pytest.raises(ValidationError):
            ScheduleEvent.model_validate(
                {
                    "period": 0,
                    "order_index": 0,
                    "event_type": "crew_release",
                    "unexpected": True,
                }
            )
