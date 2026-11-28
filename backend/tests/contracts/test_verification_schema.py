"""VerificationReport, PlanMetrics, PeriodState, PlanResult and Job tests.

These are the Shrikar-owned canonical schemas the frontend gates rendering on
(``frontend/src/App.tsx``) — field names are grounded in the mathematical
contract and the optimizer's benchmark economics summary.
"""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.schemas import (
    Job,
    JobStatus,
    OptimizationJob,
    PeriodState,
    PlanMetrics,
    PlanResult,
    VerificationCheck,
    VerificationReport,
    VerificationVerdict,
)


def make_metrics() -> dict:
    # Field names mirror benchmarks/results/results.json exactly.
    return {
        "total_cost_inr": 40_000_000,
        "makespan_periods": 4,
        "total_livelihood_penalty": 4,
        "realized_revenue_within_horizon_inr": 57_000_000,
        "pending_revenue_after_horizon_inr": 0,
        "final_cash_balance_inr": 113_000_000,
        "min_cash_balance_inr": 96_000_000,
    }


def make_period_states(horizon: int = 5) -> list[dict]:
    states = []
    for period in range(horizon):
        states.append(
            {
                "period": period,
                "vacant_housing": {"standard": 10, "accessible": 1, "livelihood": 2},
                "available_crews": 2,
                "cash_balance_inr": 96_000_000,
                "construction_expenditure_inr": 4_000_000,
                "sale_revenue_inr": 0,
            }
        )
    return states


def make_plan() -> dict:
    return {
        "schema_version": "1.0",
        "plan_id": "PLAN_001",
        "scenario_id": "SYNTH_BENCH_10_S42",
        "job_id": "JOB_001",
        "parent_plan_id": None,
        "preset": "balanced",
        "solver_status": "OPTIMAL",
        "schedule": [
            {
                "block_id": "B001",
                "configuration_id": "B001_STD",
                "start_period": 0,
                "completion_period": 4,
            }
        ],
        "metrics": make_metrics(),
        "period_states": make_period_states(),
    }


class TestVerificationReport:
    def make_report(self, verdict: str) -> dict:
        return {
            "schema_version": "1.0",
            "plan_id": "PLAN_001",
            "scenario_id": "SYNTH_BENCH_10_S42",
            "verdict": verdict,
            "checks": [
                {"check_id": "exactly_one_start", "constraint_ref": "4.1", "passed": True},
                {"check_id": "housing_cascade", "constraint_ref": "4.2", "passed": True},
                {"check_id": "crew_capacity", "constraint_ref": "4.3", "passed": True},
                {"check_id": "financial_feasibility", "constraint_ref": "4.4", "passed": True},
                {"check_id": "makespan", "constraint_ref": "4.5", "passed": True},
                {"check_id": "event_ordering", "constraint_ref": "5", "passed": True},
            ],
            "discrepancies": [],
        }

    def test_accepted_when_all_checks_pass(self):
        report = VerificationReport.model_validate(self.make_report("ACCEPTED"))
        assert report.verdict is VerificationVerdict.ACCEPTED

    def test_rejected_with_failed_check(self):
        raw = self.make_report("REJECTED")
        raw["checks"][3]["passed"] = False
        raw["checks"][3]["message"] = "Period 2 cash balance negative"
        raw["discrepancies"] = ["Period 2 cash balance negative"]
        report = VerificationReport.model_validate(raw)
        assert report.verdict is VerificationVerdict.REJECTED

    def test_accepted_with_failed_check_rejected(self):
        raw = self.make_report("ACCEPTED")
        raw["checks"][0]["passed"] = False
        with pytest.raises(ValidationError):
            VerificationReport.model_validate(raw)

    def test_rejected_with_all_checks_passed_rejected(self):
        raw = self.make_report("REJECTED")
        with pytest.raises(ValidationError):
            VerificationReport.model_validate(raw)

    def test_duplicate_check_ids_rejected(self):
        raw = self.make_report("ACCEPTED")
        raw["checks"].append(raw["checks"][0])
        with pytest.raises(ValidationError):
            VerificationReport.model_validate(raw)

    def test_empty_checks_rejected(self):
        raw = self.make_report("ACCEPTED")
        raw["checks"] = []
        with pytest.raises(ValidationError):
            VerificationReport.model_validate(raw)

    def test_invalid_verdict_rejected(self):
        with pytest.raises(ValidationError):
            VerificationReport.model_validate(self.make_report("MAYBE"))

    def test_unknown_field_rejected(self):
        raw = self.make_report("ACCEPTED")
        raw["auditor_name"] = "nobody"
        with pytest.raises(ValidationError):
            VerificationReport.model_validate(raw)


class TestMonetaryValidation:
    """Non-negative monetary values across finance models."""

    @pytest.mark.parametrize(
        "field",
        ["total_cost_inr", "total_livelihood_penalty",
         "realized_revenue_within_horizon_inr",
         "pending_revenue_after_horizon_inr"],
    )
    def test_negative_metric_rejected(self, field):
        metrics = make_metrics()
        metrics[field] = -1
        with pytest.raises(ValidationError):
            PlanMetrics.model_validate(metrics)

    def test_negative_cash_balances_allowed(self):
        """Infeasible trajectories must be representable: min/final cash may be
        negative so the finance engine can measure deficits instead of silently
        clamping them to zero."""
        metrics = make_metrics()
        metrics["min_cash_balance_inr"] = -5_000_000
        metrics["final_cash_balance_inr"] = -2_000_000
        validated = PlanMetrics.model_validate(metrics)
        assert validated.min_cash_balance_inr == -5_000_000
        assert validated.final_cash_balance_inr == -2_000_000

    @pytest.mark.parametrize(
        ("field", "bad_value"),
        [
            ("construction_expenditure_inr", -1),
            ("sale_revenue_inr", -1),
            ("available_crews", -1),
            ("capital_inflow_inr", -1),
        ],
    )
    def test_negative_period_state_value_rejected(self, field, bad_value):
        state = make_period_states(1)[0]
        state[field] = bad_value
        with pytest.raises(ValidationError):
            PeriodState.model_validate(state)

    def test_negative_closing_cash_allowed(self):
        """Closing cash may be negative so the finance engine can represent
        temporarily cash-negative (infeasible) trajectories and measure
        deficits instead of rejecting the state outright."""
        state = make_period_states(1)[0]
        state["cash_balance_inr"] = -10_000_000
        validated = PeriodState.model_validate(state)
        assert validated.cash_balance_inr == -10_000_000

    def test_negative_period_index_rejected(self):
        state = make_period_states(1)[0]
        state["period"] = -1
        with pytest.raises(ValidationError):
            PeriodState.model_validate(state)


class TestPlanResult:
    def test_valid_plan_accepted(self):
        plan = PlanResult.model_validate(make_plan())
        assert plan.plan_id == "PLAN_001"
        assert plan.metrics.makespan_periods == 4

    def test_feasible_plan_accepted(self):
        raw = make_plan()
        raw["solver_status"] = "FEASIBLE"
        assert PlanResult.model_validate(raw).solver_status.value == "FEASIBLE"

    @pytest.mark.parametrize("bad_status", ["INFEASIBLE", "UNKNOWN", "MODEL_INVALID", "ERROR"])
    def test_non_plan_producing_solver_status_rejected(self, bad_status):
        raw = make_plan()
        raw["solver_status"] = bad_status
        with pytest.raises(ValidationError):
            PlanResult.model_validate(raw)

    def test_duplicate_schedule_block_ids_rejected(self):
        raw = make_plan()
        raw["schedule"].append(raw["schedule"][0])
        with pytest.raises(ValidationError) as exc_info:
            PlanResult.model_validate(raw)
        assert "Duplicate block_id" in str(exc_info.value)

    def test_makespan_beyond_recorded_periods_rejected(self):
        raw = make_plan()
        raw["metrics"]["makespan_periods"] = 99
        with pytest.raises(ValidationError):
            PlanResult.model_validate(raw)

    def test_schedule_start_outside_periods_rejected(self):
        raw = make_plan()
        raw["schedule"][0]["start_period"] = 7  # period_states has 5 entries (0..4)
        with pytest.raises(ValidationError):
            PlanResult.model_validate(raw)

    def test_schedule_completion_outside_periods_rejected(self):
        raw = make_plan()
        raw["schedule"][0]["completion_period"] = 6
        with pytest.raises(ValidationError):
            PlanResult.model_validate(raw)

    def test_period_states_may_be_empty(self):
        raw = make_plan()
        raw["period_states"] = []
        plan = PlanResult.model_validate(raw)
        assert plan.period_states == []

    def test_parent_plan_id_for_replan_lineage(self):
        raw = make_plan()
        raw["parent_plan_id"] = "PLAN_000"
        assert PlanResult.model_validate(raw).parent_plan_id == "PLAN_000"


class TestOptimizationJob:
    def make_job(self, status: str = "QUEUED") -> dict:
        return {"job_id": "JOB_001", "status": status}

    def test_queued_job(self):
        job = OptimizationJob.model_validate(self.make_job())
        assert job.status is JobStatus.QUEUED
        assert job.solver_status is None

    def test_succeeded_job_requires_plan_id(self):
        raw = self.make_job("SUCCEEDED")
        with pytest.raises(ValidationError):
            OptimizationJob.model_validate(raw)
        raw["plan_id"] = "PLAN_001"
        raw["solver_status"] = "OPTIMAL"
        job = OptimizationJob.model_validate(raw)
        assert job.plan_id == "PLAN_001"

    def test_failed_job_with_error(self):
        job = OptimizationJob.model_validate(
            {"job_id": "JOB_002", "status": "FAILED", "error": "solver crashed"}
        )
        assert job.error == "solver crashed"

    def test_job_alias_is_same_model(self):
        assert Job is OptimizationJob

    def test_invalid_status_rejected(self):
        with pytest.raises(ValidationError):
            OptimizationJob.model_validate(self.make_job("DONE"))

    def test_unknown_solver_status_rejected(self):
        raw = self.make_job("RUNNING")
        raw["solver_status"] = "CHUGGING_ALONG"
        with pytest.raises(ValidationError):
            OptimizationJob.model_validate(raw)
