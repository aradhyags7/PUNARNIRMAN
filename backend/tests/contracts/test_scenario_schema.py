"""Scenario schema tests against the frozen optimizer contract.

Valid-data fixtures come from Aradhya's committed synthetic benchmark
(``origin/feat/optimizer:data/synthetic/benchmark_10.json``, vendored
byte-exact into ``fixtures/``). Cross-model drift tests live in
``test_serialization.py``.
"""

from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.schemas import Block, BlockConfiguration, Scenario, coerce_scenario

FIXTURES = Path(__file__).resolve().parent / "fixtures"


def load_benchmark_scenario() -> dict:
    with open(FIXTURES / "benchmark_10.json", encoding="utf-8") as fh:
        return json.load(fh)


def make_valid_scenario() -> dict:
    """Minimal valid scenario (same shape as the frozen contract)."""
    return {
        "schema_version": "1.0",
        "scenario_id": "TEST_001",
        "name": "Minimal valid scenario",
        "dataset_kind": "synthetic",
        "currency": "INR",
        "period_months": 6,
        "horizon_periods": 8,
        "initial_capital_inr": 100_000_000,
        "max_parallel_crews": 2,
        "starter_housing": {"standard": 100, "accessible": 10, "livelihood": 20},
        "finance_policy": {"construction_payment": "upfront", "sale_revenue_lag_periods": 1},
        "blocks": [
            {
                "block_id": "B001",
                "geometry_id": None,
                "land_status": "scenario_approved",
                "required_redevelopment": True,
                "existing_households": {"standard": 55, "accessible": 2, "livelihood": 0},
                "provenance_ref": "PROV_001",
                "configurations": [
                    {
                        "configuration_id": "B001_STD",
                        "duration_periods": 4,
                        "crew_requirement": 1,
                        "rehab_capacity": {"standard": 72, "accessible": 4, "livelihood": 2},
                        "total_cost_inr": 42_000_000,
                        "sale_revenue_inr": 57_000_000,
                        "livelihood_penalty": 7,
                        "height_m": None,
                        "gross_floor_area_m2": None,
                        "provenance_ref": "PROV_001",
                    }
                ],
            }
        ],
        "provenance": [
            {
                "id": "PROV_001",
                "category": "synthetic",
                "source_name": "Test generator",
                "source_url": None,
                "dataset_version": None,
                "acquisition_date": None,
                "retrieved_at": None,
                "license": None,
                "method": "Synthetic generation",
                "limitations": [],
            }
        ],
    }


class TestValidAcceptance:
    def test_benchmark_10_round_trip(self):
        raw = load_benchmark_scenario()
        scenario = Scenario.model_validate(raw)
        assert scenario.scenario_id == "SYNTH_BENCH_10_S42"
        assert len(scenario.blocks) == 10
        # Round-trip: validation must not add, drop, or alter any field.
        assert scenario.model_dump() == raw

    def test_minimal_valid_scenario(self):
        scenario = Scenario.model_validate(make_valid_scenario())
        assert scenario.horizon_periods == 8
        assert scenario.blocks[0].configurations[0].total_cost_inr == 42_000_000

    def test_coerce_accepts_dict_and_own_model(self):
        raw = make_valid_scenario()
        coerced = coerce_scenario(raw)
        assert isinstance(coerced, Scenario)
        again = coerce_scenario(coerced)
        assert again is coerced

    def test_defaults_are_applied(self):
        raw = make_valid_scenario()
        del raw["period_months"]
        del raw["finance_policy"]
        scenario = Scenario.model_validate(raw)
        assert scenario.period_months == 6
        assert scenario.finance_policy.sale_revenue_lag_periods == 1


class TestMissingRequiredFields:
    @pytest.mark.parametrize(
        "field",
        ["scenario_id", "name", "horizon_periods", "initial_capital_inr",
         "max_parallel_crews", "starter_housing", "blocks", "provenance"],
    )
    def test_missing_top_level_field(self, field):
        raw = make_valid_scenario()
        del raw[field]
        with pytest.raises(ValidationError) as exc_info:
            Scenario.model_validate(raw)
        assert field in str(exc_info.value)

    def test_missing_block_fields(self):
        raw = make_valid_scenario()
        del raw["blocks"][0]["existing_households"]
        with pytest.raises(ValidationError) as exc_info:
            Scenario.model_validate(raw)
        assert "existing_households" in str(exc_info.value)

    def test_missing_configuration_fields(self):
        raw = make_valid_scenario()
        del raw["blocks"][0]["configurations"][0]["rehab_capacity"]
        with pytest.raises(ValidationError) as exc_info:
            Scenario.model_validate(raw)
        assert "rehab_capacity" in str(exc_info.value)

    def test_empty_blocks_rejected(self):
        raw = make_valid_scenario()
        raw["blocks"] = []
        with pytest.raises(ValidationError):
            Scenario.model_validate(raw)

    def test_empty_provenance_rejected(self):
        raw = make_valid_scenario()
        raw["provenance"] = []
        with pytest.raises(ValidationError):
            Scenario.model_validate(raw)


class TestInvalidValues:
    @pytest.mark.parametrize(
        ("field", "bad_value"),
        [
            ("horizon_periods", 0),
            ("horizon_periods", -3),
            ("period_months", 0),
            ("initial_capital_inr", -1),
            ("max_parallel_crews", 0),
            ("dataset_kind", "fictional"),
            ("currency", "USD"),
        ],
    )
    def test_invalid_top_level_values(self, field, bad_value):
        raw = make_valid_scenario()
        raw[field] = bad_value
        with pytest.raises(ValidationError):
            Scenario.model_validate(raw)

    @pytest.mark.parametrize("category", ["standard", "accessible", "livelihood"])
    def test_negative_housing_counts(self, category):
        raw = make_valid_scenario()
        raw["starter_housing"][category] = -1
        with pytest.raises(ValidationError):
            Scenario.model_validate(raw)

    @pytest.mark.parametrize(
        ("field", "bad_value"),
        [
            ("duration_periods", 0),
            ("crew_requirement", 0),
            ("total_cost_inr", -100),
            ("sale_revenue_inr", -100),
            ("livelihood_penalty", -1),
        ],
    )
    def test_invalid_configuration_values(self, field, bad_value):
        raw = make_valid_scenario()
        raw["blocks"][0]["configurations"][0][field] = bad_value
        with pytest.raises(ValidationError):
            Scenario.model_validate(raw)

    def test_invalid_land_status(self):
        raw = make_valid_scenario()
        raw["blocks"][0]["land_status"] = "maybe_later"
        with pytest.raises(ValidationError):
            Scenario.model_validate(raw)

    def test_non_finite_measurements_rejected(self):
        raw = make_valid_scenario()
        raw["blocks"][0]["configurations"][0]["height_m"] = float("inf")
        with pytest.raises(ValidationError):
            Scenario.model_validate(raw)

    def test_extra_top_level_field_rejected(self):
        raw = make_valid_scenario()
        raw["surprise_field"] = True
        with pytest.raises(ValidationError):
            Scenario.model_validate(raw)

    def test_extra_block_field_rejected(self):
        raw = make_valid_scenario()
        raw["blocks"][0]["market_value"] = 999
        with pytest.raises(ValidationError):
            Scenario.model_validate(raw)


class TestUniqueIdentifiers:
    def test_duplicate_block_ids_rejected(self):
        raw = make_valid_scenario()
        # A deep copy keeps the same block_id -> real duplicate.
        raw["blocks"].append(deepcopy(raw["blocks"][0]))
        with pytest.raises(ValidationError) as exc_info:
            Scenario.model_validate(raw)
        assert "Duplicate block_id" in str(exc_info.value)

    def test_duplicate_configuration_ids_rejected(self):
        raw = make_valid_scenario()
        dup = deepcopy(raw["blocks"][0]["configurations"][0])
        dup["configuration_id"] = "B001_STD"
        raw["blocks"][0]["configurations"].append(dup)
        with pytest.raises(ValidationError) as exc_info:
            Scenario.model_validate(raw)
        assert "Duplicate configuration_id" in str(exc_info.value)

    def test_duplicate_provenance_ids_rejected(self):
        raw = make_valid_scenario()
        raw["provenance"].append(deepcopy(raw["provenance"][0]))
        with pytest.raises(ValidationError) as exc_info:
            Scenario.model_validate(raw)
        assert "Duplicate provenance id" in str(exc_info.value)


class TestReferentialIntegrity:
    def test_unknown_block_provenance_ref(self):
        raw = make_valid_scenario()
        raw["blocks"][0]["provenance_ref"] = "PROV_MISSING"
        with pytest.raises(ValidationError) as exc_info:
            Scenario.model_validate(raw)
        assert "provenance_ref" in str(exc_info.value)

    def test_unknown_configuration_provenance_ref(self):
        raw = make_valid_scenario()
        raw["blocks"][0]["configurations"][0]["provenance_ref"] = "PROV_MISSING"
        with pytest.raises(ValidationError) as exc_info:
            Scenario.model_validate(raw)
        assert "provenance_ref" in str(exc_info.value)


class TestRequiredRedevelopmentRules:
    def test_required_block_without_approval_rejected(self):
        raw = make_valid_scenario()
        raw["blocks"][0]["land_status"] = "candidate"
        with pytest.raises(ValidationError) as exc_info:
            Scenario.model_validate(raw)
        assert "scenario_approved" in str(exc_info.value)

    def test_required_block_without_configurations_rejected(self):
        raw = make_valid_scenario()
        raw["blocks"][0]["configurations"] = []
        with pytest.raises(ValidationError) as exc_info:
            Scenario.model_validate(raw)
        assert "at least one configuration" in str(exc_info.value)

    def test_optional_block_may_lack_configurations(self):
        raw = make_valid_scenario()
        raw["blocks"][0]["required_redevelopment"] = False
        raw["blocks"][0]["land_status"] = "candidate"
        raw["blocks"][0]["configurations"] = []
        scenario = Scenario.model_validate(raw)
        assert scenario.blocks[0].configurations == []

    def test_validation_error_is_clear_and_actionable(self):
        """Duplicate config error must name the offending block."""
        raw = make_valid_scenario()
        dup = deepcopy(raw["blocks"][0]["configurations"][0])
        raw["blocks"][0]["configurations"].append(dup)
        with pytest.raises(ValidationError) as exc_info:
            Scenario.model_validate(raw)
        message = str(exc_info.value)
        assert "B001" in message  # offending block identified
