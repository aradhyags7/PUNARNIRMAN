"""Versioned public endpoints for scenario planning."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BeforeValidator

from app.schemas import (
    HealthResponse, JobSubmissionResponse, OptimizationJob, OptimizationRequest, PlanResult,
    ReplanRequest, Scenario, ScenarioSummary, ScheduleResult, VerificationReport,
)
from app.services.planning import accepted_result, submit_optimization, submit_replan
from app.services.runtime import Runtime
from app.storage import ResultNotFoundError

router = APIRouter(prefix="/api/v1")
ASSETS = {
    "boundary.geojson": "application/geo+json",
    "buildings.geojson": "application/geo+json",
    "blocks.geojson": "application/geo+json",
    "roads.geojson": "application/geo+json",
    "context_buildings.geojson": "application/geo+json",
    "context_roads.geojson": "application/geo+json",
    "context_railways.geojson": "application/geo+json",
    "context.provenance.json": "application/json",
    "study_osm_heights.json": "application/json",
    "facilities.geojson": "application/geo+json",
    "satellite_rgb.png": "image/png",
    "satellite_rgb.metadata.json": "application/json",
    "study_area_manifest.json": "application/json",
}


def runtime_from(request: Request) -> Runtime:
    return request.app.state.runtime


def normalize_preset(payload: Any) -> Any:
    if isinstance(payload, dict):
        preset = payload.get("preset")
        if preset == "cost":
            return {**payload, "preset": "economic"}
        if preset == "time":
            return {**payload, "preset": "accelerated"}
    return payload


RuntimeDependency = Annotated[Runtime, Depends(runtime_from)]
IdempotencyKey = Annotated[str | None, Header(alias="Idempotency-Key", min_length=1, max_length=128)]
OptimizeBody = Annotated[OptimizationRequest, BeforeValidator(normalize_preset)]
ReplanBody = Annotated[ReplanRequest, BeforeValidator(normalize_preset)]


@router.get("/health")
def health(runtime: RuntimeDependency) -> HealthResponse:
    return HealthResponse(queue_mode=runtime.settings.queue_mode)


@router.get("/scenarios")
def list_scenarios(runtime: RuntimeDependency) -> list[ScenarioSummary]:
    return [
        ScenarioSummary(scenario_id=row.scenario_id, name=row.name, dataset_kind=row.dataset_kind)
        for row in runtime.scenarios.list(limit=1000)
    ]


@router.get("/scenarios/{scenario_id}")
def get_scenario(scenario_id: str, runtime: RuntimeDependency) -> Scenario:
    return runtime.scenarios.load_required(scenario_id)


def asset_file(runtime: Runtime, scenario_id: str, filename: str):
    root = runtime.settings.assets_dir
    if root is None or filename not in ASSETS:
        return None
    base = root.resolve()
    file = (base / scenario_id / filename).resolve()
    return file if file.is_relative_to(base) and file.is_file() else None


@router.get("/scenarios/{scenario_id}/assets")
def get_assets(scenario_id: str, runtime: RuntimeDependency) -> dict[str, Any]:
    runtime.scenarios.get_required(scenario_id)
    return {
        "schema_version": "1.0", "scenario_id": scenario_id,
        "assets": {
            filename: f"/api/v1/scenarios/{scenario_id}/assets/{filename}"
            for filename in ASSETS if asset_file(runtime, scenario_id, filename) is not None
        },
    }


@router.get("/scenarios/{scenario_id}/assets/{filename}")
def get_asset(scenario_id: str, filename: str, runtime: RuntimeDependency) -> FileResponse:
    runtime.scenarios.get_required(scenario_id)
    file = asset_file(runtime, scenario_id, filename)
    if file is None:
        raise HTTPException(404, "Scenario asset not found.")
    return FileResponse(file, media_type=ASSETS[filename])


@router.post("/optimize", status_code=202)
def optimize(payload: OptimizeBody, runtime: RuntimeDependency, key: IdempotencyKey = None) -> JobSubmissionResponse:
    job = submit_optimization(runtime, payload, key)
    return JobSubmissionResponse(job_id=job.job_id, status=job.public_status)


@router.get("/jobs/{job_id}")
def get_job(job_id: str, runtime: RuntimeDependency) -> OptimizationJob:
    return runtime.jobs.get_required(job_id).to_public_job()


@router.get("/jobs/{job_id}/result", response_model=PlanResult | ScheduleResult)
def get_job_result(job_id: str, runtime: RuntimeDependency) -> PlanResult | ScheduleResult:
    job = runtime.jobs.get_required(job_id)
    if not job.is_completed:
        raise HTTPException(409, "This job has no completed result.")
    if job.plan_id is not None:
        return get_plan(job.plan_id, runtime)
    result = runtime.work.outcome(job_id)
    if result is None:
        raise ResultNotFoundError("Job result not found.")
    return result


@router.get("/plans/{plan_id}")
def get_plan(plan_id: str, runtime: RuntimeDependency) -> PlanResult:
    return runtime.results.load_plan(accepted_result(runtime, plan_id).job_id)


@router.get("/plans/{plan_id}/verification")
def get_verification(plan_id: str, runtime: RuntimeDependency) -> VerificationReport:
    return runtime.results.load_verification(accepted_result(runtime, plan_id).job_id)


@router.get("/jobs/{job_id}/verification")
def get_job_verification(job_id: str, runtime: RuntimeDependency) -> VerificationReport:
    job = runtime.jobs.get_required(job_id)
    if job.plan_id is not None:
        return get_verification(job.plan_id, runtime)
    report = runtime.work.rejected_verification(job_id)
    if report is None:
        raise ResultNotFoundError("Independent verification is unavailable for this job.")
    return report


@router.post("/plans/{plan_id}/replan", status_code=202)
def replan(plan_id: str, payload: ReplanBody, runtime: RuntimeDependency, key: IdempotencyKey = None) -> JobSubmissionResponse:
    if payload.plan_id != plan_id:
        raise HTTPException(409, "The plan ID in the request must match the URL.")
    job = submit_replan(runtime, payload, key)
    return JobSubmissionResponse(job_id=job.job_id, status=job.public_status)


@router.get("/benchmarks")
def get_benchmarks(runtime: RuntimeDependency) -> FileResponse:
    path = runtime.settings.benchmarks_path
    if not path.is_file():
        raise HTTPException(404, "Benchmark results are unavailable.")
    return FileResponse(path, media_type="application/json")
