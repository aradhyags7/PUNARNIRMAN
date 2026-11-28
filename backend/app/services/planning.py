"""Scenario overrides, plan lookup and independently replayed plan metrics."""

from __future__ import annotations

from app.finance import calculate_metrics
from app.optimizer.model import validate_model_domains
from app.schemas import (
    OptimizationRequest, PlanResult, ReplanRequest, Scenario, ScheduleResult,
    VerificationReport, VerificationVerdict,
)
from app.storage import JobRecord, ResultNotFoundError, ResultRecord

from .runtime import Runtime


class ReplanConflict(ValueError):
    pass


def submit_optimization(runtime: Runtime, request: OptimizationRequest, key: str | None) -> JobRecord:
    scenario = runtime.scenarios.load_required(request.scenario_id)
    if request.overrides is not None:
        data = scenario.model_dump(mode="json")
        data.update(request.overrides.model_dump(mode="json", exclude_none=True))
        scenario = Scenario.model_validate(data)
    validate_model_domains(scenario, enforce_public_bounds=True)
    return runtime.work.submit(
        scenario, request.preset, idempotency_key=key, limit=runtime.settings.max_active_jobs,
        max_attempts=runtime.settings.max_attempts,
    )


def accepted_result(runtime: Runtime, plan_id: str) -> ResultRecord:
    result = runtime.results.get_by_plan_id(plan_id)
    if result is not None and result.verification_status is VerificationVerdict.ACCEPTED:
        job = runtime.jobs.get_required(result.job_id)
        if job.is_completed and job.plan_id == plan_id:
            return result
    raise ResultNotFoundError("Verified plan not found.")


def submit_replan(runtime: Runtime, request: ReplanRequest, key: str | None) -> JobRecord:
    parent = accepted_result(runtime, request.plan_id)
    plan = runtime.results.load_plan(parent.job_id)
    if plan.parent_plan_id is not None:
        raise ReplanConflict("This cost shock requires an original plan.")
    parent_input = runtime.work.load(parent.job_id)
    if parent_input is None:
        raise ReplanConflict("The original plan has no stored scenario snapshot.")
    if request.disruption.effective_period >= parent_input.scenario.horizon_periods:
        raise ValueError("The effective period must be within the planning horizon.")
    return runtime.work.submit(
        parent_input.scenario, request.preset, replan=request, idempotency_key=key,
        limit=runtime.settings.max_active_jobs, max_attempts=runtime.settings.max_attempts,
    )


def build_plan(
    job: JobRecord,
    scenario: Scenario,
    scenario_hash: str,
    schedule: ScheduleResult,
    verification: VerificationReport,
    replan: ReplanRequest | None,
) -> PlanResult:
    if not verification.verified or verification.financial_summary is None:
        raise ValueError("A public plan requires an accepted independent replay.")
    return PlanResult(
        plan_id=verification.plan_id, scenario_id=scenario.scenario_id,
        scenario_hash=scenario_hash, job_id=job.job_id, preset=job.preset,
        parent_plan_id=replan.plan_id if replan else None, solver_status=schedule.status,
        solver_runtime_ms=schedule.solver_runtime_ms, objective_value=schedule.objective_value,
        best_objective_bound=schedule.best_objective_bound,
        objective_gap=schedule.solver_metadata.get("objective_gap"),
        verification_status=verification.verdict, schedule=schedule.schedule,
        period_states=verification.period_states,
        metrics=calculate_metrics(scenario, verification.period_states),
    )
