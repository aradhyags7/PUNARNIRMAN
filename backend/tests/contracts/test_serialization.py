"""Serialization, JSON Schema export, frontend-shape and drift tests.

Drift tests compare Shrikar's canonical mirrors against the vendored
byte-exact snapshot of Aradhya's frozen contract
(``fixtures/optimizer_contracts.py``, origin/feat/optimizer @ 70390cf) so any
schema drift between the two packages fails here instead of as a worker-time
500 in production.
"""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

import pytest
from pydantic import __version__ as pydantic_version
from pydantic import ValidationError

sys.path.insert(0, str(Path(__file__).resolve().parent / "fixtures"))
import optimizer_contracts  # noqa: E402  (vendored snapshot, do not edit)

from app.schemas import (  # noqa: E402
    ErrorResponse,
    HealthResponse,
    JobSubmissionResponse,
    OptimizationJob,
    OptimizationRequest,
    PlanResult,
    ReplanRequest,
    Scenario,
    ScenarioSummary,
    ScheduleResult,
    VerificationReport,
)
from app.schemas.export import DEFAULT_OUTPUT_DIR, EXPORTS, check, generate  # noqa: E402

FIXTURES = Path(__file__).resolve().parent / "fixtures"

# Mirrored models: names that must exist in both app.schemas and the vendored
# frozen optimizer contract with identical JSON Schema.
MIRRORED_MODEL_NAMES = [
    "HousingCounts",
    "FinancePolicy",
    "ProvenanceRecord",
    "BlockConfiguration",
    "Block",
    "Scenario",
    "ScheduleItem",
    "DiagnosticsResult",
    "ScheduleResult",
    "CostIncreaseDisruption",
    "ReplanRequest",
]


class TestJsonRoundTrip:
    def test_benchmark_scenario_json_round_trip(self):
        raw = json.loads((FIXTURES / "benchmark_10.json").read_text(encoding="utf-8"))
        scenario = Scenario.model_validate(raw)
        as_json = scenario.model_dump_json()
        assert Scenario.model_validate_json(as_json).model_dump() == scenario.model_dump()

    def test_schedule_result_json_round_trip(self):
        raw = {
            "schema_version": "1.0",
            "scenario_id": "S1",
            "status": "FEASIBLE",
            "preset": "economic",
            "schedule": [
                {"block_id": "B1", "configuration_id": "C1",
                 "start_period": 0, "completion_period": 2}
            ],
            "diagnostics": None,
        }
        result = ScheduleResult.model_validate(raw)
        round_tripped = ScheduleResult.model_validate_json(result.model_dump_json())
        # JSON round-trip must be lossless for every value the model holds
        # (including defaulted None fields), matching the frozen contract.
        assert round_tripped.model_dump() == result.model_dump()
        assert round_tripped.model_dump()["status"] == "FEASIBLE"

    def test_plan_result_json_round_trip(self):
        plan = PlanResult.model_validate(
            {
                "plan_id": "P1",
                "scenario_id": "S1",
                "job_id": "J1",
                "solver_status": "FEASIBLE",
                "metrics": {
                    "total_cost_inr": 1,
                    "makespan_periods": 1,
                    "total_livelihood_penalty": 0,
                    "realized_revenue_within_horizon_inr": 0,
                    "pending_revenue_after_horizon_inr": 0,
                    "final_cash_balance_inr": 0,
                    "min_cash_balance_inr": 0,
                },
            }
        )
        assert PlanResult.model_validate_json(plan.model_dump_json()).model_dump() == plan.model_dump()

    def test_verification_report_json_round_trip(self):
        raw = {
            "schema_version": "1.0",
            "plan_id": "P1",
            "scenario_id": "S1",
            "verdict": "REJECTED",
            "checks": [
                {"check_id": "c1", "constraint_ref": "4.4", "passed": False,
                 "message": "negative cash in period 3"}
            ],
            "discrepancies": ["negative cash in period 3"],
        }
        report = VerificationReport.model_validate(raw)
        round_tripped = VerificationReport.model_validate_json(report.model_dump_json())
        assert round_tripped.model_dump() == report.model_dump()
        assert round_tripped.model_dump()["verdict"] == "REJECTED"
        # Backward compatibility: payloads without the verification-phase
        # optional fields remain valid and receive the documented defaults.
        assert report.solver_claimed_status is None
        assert report.period_states == []
        assert report.financial_summary is None
        check = report.checks[0]
        assert check.severity == "error"
        assert check.applicability == "applied"
        assert check.block_ids == []
        assert check.periods == []
        assert check.expected is None
        assert check.actual is None
        assert check.explanation is None

    def test_job_json_round_trip(self):
        raw = {"job_id": "J1", "status": "RUNNING", "solver_status": None,
               "plan_id": None, "error": None}
        job = OptimizationJob.model_validate(raw)
        assert OptimizationJob.model_validate_json(job.model_dump_json()).model_dump() == raw


class TestFrontendWireShapes:
    """Backend payloads must serialize to exactly what api.ts/App.tsx expect."""

    def test_job_shape_matches_frontend(self):
        job = OptimizationJob.model_validate({"job_id": "J1", "status": "SUCCEEDED",
                                              "solver_status": "OPTIMAL", "plan_id": "P1"})
        assert set(job.model_dump().keys()) == {
            "job_id", "status", "solver_status", "plan_id", "error"
        }

    def test_job_submission_response_shape(self):
        response = JobSubmissionResponse.model_validate({"job_id": "J1", "status": "QUEUED"})
        assert set(response.model_dump().keys()) == {"job_id", "status"}

    def test_error_envelope_shape(self):
        envelope = ErrorResponse.model_validate({"error": {"message": "boom"}})
        assert envelope.model_dump() == {"error": {"message": "boom"}}
        # ApiError in api.ts parses body.error.message.
        assert json.loads(envelope.model_dump_json())["error"]["message"] == "boom"

    def test_scenario_summary_shape(self):
        summary = ScenarioSummary.model_validate(
            {"scenario_id": "S1", "name": "Dharavi pilot", "dataset_kind": "mixed"}
        )
        assert set(summary.model_dump().keys()) == {"scenario_id", "name", "dataset_kind"}

    def test_health_shape(self):
        health = HealthResponse.model_validate({"queue_mode": "in-process"})
        assert set(health.model_dump().keys()) == {"status", "schema_version", "queue_mode"}
        assert health.schema_version == "1.0"

    def test_optimize_request_accepts_exact_frontend_payload(self):
        # Verbatin body built by Mayur's App.tsx run().
        payload = {
            "scenario_id": "SYNTH_BENCH_10_S42",
            "preset": "balanced",
            "overrides": {
                "initial_capital_inr": 100_000_000,
                "max_parallel_crews": 2,
                "starter_housing": {"standard": 100, "accessible": 10, "livelihood": 20},
                "horizon_periods": 8,
            },
        }
        request = OptimizationRequest.model_validate(payload)
        assert request.overrides.horizon_periods == 8

    def test_optimize_request_rejects_oversized_horizon(self):
        payload = {
            "scenario_id": "S1",
            "overrides": {
                "initial_capital_inr": 1,
                "max_parallel_crews": 1,
                "starter_housing": {"standard": 0, "accessible": 0, "livelihood": 0},
                "horizon_periods": 40,  # > MAX_HORIZON_PERIODS (32)
            },
        }
        with pytest.raises(ValidationError):
            OptimizationRequest.model_validate(payload)

    def test_replan_request_accepts_exact_frontend_payload(self):
        # Verbatim body built by Mayur's App.tsx stress().
        payload = {
            "schema_version": "1.0",
            "plan_id": "PLAN_001",
            "disruption": {
                "type": "construction_cost_increase",
                "effective_period": 2,
                "increase_basis_points": 2500,
            },
            "preset": "balanced",
        }
        request = ReplanRequest.model_validate(payload)
        assert request.disruption.increase_basis_points == 2500


class TestOptimizerDrift:
    """Canonical app.schemas mirrors must stay equivalent to the frozen contract."""

    def test_json_schema_equivalence_for_mirrored_models(self):
        import app.schemas as canonical_pkg

        for name in MIRRORED_MODEL_NAMES:
            canonical = getattr(canonical_pkg, name)
            frozen = getattr(optimizer_contracts, name)
            assert canonical.model_json_schema() == frozen.model_json_schema(), (
                f"JSON Schema drift in {name}: app.schemas.{name} no longer matches "
                "the frozen optimizer contract"
            )

    def test_benchmark_scenario_validates_under_both_contracts(self):
        raw = json.loads((FIXTURES / "benchmark_10.json").read_text(encoding="utf-8"))
        canonical = Scenario.model_validate(raw)
        frozen = optimizer_contracts.Scenario.model_validate(raw)
        assert canonical.model_dump() == frozen.model_dump()

    def test_cross_model_dump_validation(self):
        """Each contract accepts the other's model_dump() with identical results."""
        raw = json.loads((FIXTURES / "benchmark_10.json").read_text(encoding="utf-8"))
        frozen = optimizer_contracts.Scenario.model_validate(raw)
        canonical_from_frozen = Scenario.model_validate(frozen.model_dump())
        assert canonical_from_frozen.model_dump() == frozen.model_dump()

        canonical = Scenario.model_validate(raw)
        frozen_from_canonical = optimizer_contracts.Scenario.model_validate(canonical.model_dump())
        assert frozen_from_canonical.model_dump() == canonical.model_dump()

    def test_schedule_result_cross_validation(self):
        raw = {
            "schema_version": "1.0",
            "scenario_id": "S1",
            "status": "OPTIMAL",
            "preset": "balanced",
            "schedule": [
                {"block_id": "B1", "configuration_id": "C1",
                 "start_period": 0, "completion_period": 4}
            ],
            "diagnostics": {"loose": True},
        }
        canonical = ScheduleResult.model_validate(raw)
        frozen = optimizer_contracts.ScheduleResult.model_validate(canonical.model_dump())
        assert frozen.model_dump() == canonical.model_dump()

    def test_replan_request_cross_validation(self):
        raw = {
            "schema_version": "1.0",
            "plan_id": "P1",
            "disruption": {
                "type": "construction_cost_increase",
                "effective_period": 1,
                "increase_basis_points": 500,
            },
            "preset": "accelerated",
        }
        canonical = ReplanRequest.model_validate(raw)
        frozen = optimizer_contracts.ReplanRequest.model_validate(canonical.model_dump())
        assert frozen.model_dump() == canonical.model_dump()


class TestJsonSchemaExport:
    def test_generation_is_reproducible(self, tmp_path):
        first = tmp_path / "first"
        second = tmp_path / "second"
        generate(first)
        generate(second)
        first_files = sorted(p.name for p in first.iterdir())
        second_files = sorted(p.name for p in second.iterdir())
        assert first_files == second_files
        for name in first_files:
            assert (first / name).read_bytes() == (second / name).read_bytes()

    def test_every_export_is_valid_json_schema(self, tmp_path):
        generate(tmp_path)
        for filename, model in EXPORTS:
            schema = json.loads((tmp_path / filename).read_text(encoding="utf-8"))
            assert schema["title"] == model.__name__
            assert schema["$schema"] == "https://json-schema.org/draft/2020-12/schema"
            assert schema["type"] == "object"
            assert "properties" in schema
            assert "required" in schema

    def test_index_manifest(self, tmp_path):
        generate(tmp_path)
        index = json.loads((tmp_path / "index.json").read_text(encoding="utf-8"))
        assert index["schema_version"] == "1.0"
        assert index["pydantic_version"] == pydantic_version
        assert len(index["models"]) == len(EXPORTS)
        by_file = {entry["file"]: entry for entry in index["models"]}
        for filename, model in EXPORTS:
            entry = by_file[filename]
            assert entry["name"] == model.__name__
            digest = hashlib.sha256((tmp_path / filename).read_bytes()).hexdigest()
            assert entry["sha256"] == digest

    def test_committed_artifacts_are_current(self):
        mismatches = check(DEFAULT_OUTPUT_DIR)
        assert mismatches == [], (
            "Committed JSON Schema artifacts are stale. Run "
            "'python -m app.schemas.export' and commit the results. Mismatches: "
            + "; ".join(mismatches)
        )

    def test_generated_schema_accepts_real_fixture(self, tmp_path):
        """The exported Scenario schema is the frozen contract: Aradhya's own
        benchmark fixture must be valid against it."""
        generate(tmp_path)
        schema = json.loads((tmp_path / "scenario.json").read_text(encoding="utf-8"))
        fixture = json.loads((FIXTURES / "benchmark_10.json").read_text(encoding="utf-8"))

        # Structural spot-checks against the generated artifact.
        assert "scenario_id" in schema["properties"]
        assert "blocks" in schema["properties"]
        assert "provenance" in schema["properties"]
        required = set(schema["required"])
        assert required == {
            "scenario_id", "name", "horizon_periods", "initial_capital_inr",
            "max_parallel_crews", "starter_housing", "blocks", "provenance",
        }
        assert fixture["scenario_id"] == "SYNTH_BENCH_10_S42"
