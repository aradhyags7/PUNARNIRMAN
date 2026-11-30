"""Project-oriented planning API for the transit-and-return model."""
from __future__ import annotations

from functools import lru_cache
import re
from threading import Lock
from time import monotonic, sleep
from typing import Annotated

import requests
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.responses import FileResponse
from pydantic import Field

from app.config import REPO_ROOT

from .configuration import Review, site_context
from .contracts import Contract, Shock, Strategy
from .geography import USER_AGENT, bundled_study_model, checked_boundary, facts
from .projects import ProjectStore

router = APIRouter(prefix="/api/v2")
search_lock = Lock()
last_search = 0.0


def store(request: Request) -> ProjectStore:
    return request.app.state.runtime.projects


Projects = Annotated[ProjectStore, Depends(store)]
Key = Annotated[str | None, Header(alias="Idempotency-Key", min_length=1, max_length=128)]


class Boundary(Contract):
    boundary: dict


class NewProject(Boundary):
    name: str = Field(min_length=2, max_length=100)
    boundary_confirmed: bool


class Revision(Contract):
    version: int = Field(ge=1)


class Analysis(Revision):
    target: int = Field(default=3, ge=2, le=12)


class Configure(Revision):
    review: Review


class SiteBoundary(Revision, Boundary):
    pass


class Optimize(Revision):
    strategy: Strategy = "balanced"


@router.get("/demo/cached")
def cached_demo():
    path = REPO_ROOT / "data" / "demo" / "punarnirman_v2_verified_snapshot.json"
    if not path.is_file():
        raise HTTPException(404, "The bundled verified snapshot is unavailable. Run the live demo instead.")
    return FileResponse(path, media_type="application/json")


@router.post("/boundaries/inspect")
def inspect_boundary(payload: Boundary):
    boundary = checked_boundary(payload.boundary)
    return {**facts(boundary), "existing_preview": bundled_study_model(boundary)}


@router.post("/projects", status_code=201)
def create_project(payload: NewProject, projects: Projects):
    if not payload.boundary_confirmed or len(payload.name.strip()) < 2:
        raise HTTPException(422, "Confirm the selected boundary and enter a project name.")
    return projects.create(payload.name, payload.boundary)


@router.get("/projects")
def list_projects(projects: Projects):
    return projects.list()


@router.get("/projects/{identifier}")
def get_project(identifier: str, projects: Projects, version: int | None = None):
    return projects.project(identifier, version)


@router.get("/projects/{identifier}/plans")
def project_plans(identifier: str, projects: Projects):
    return projects.history(identifier)


@router.post("/projects/{identifier}/analyze", status_code=202)
def analyze_project(identifier: str, payload: Analysis, projects: Projects, key: Key = None):
    return projects.submit(identifier, payload.version, "analyze", {"target": payload.target}, key)


@router.post("/projects/{identifier}/transit-sites/inspect")
def inspect_transit_site(identifier: str, payload: SiteBoundary, projects: Projects):
    project = projects.project(identifier, payload.version)
    if not project.get("assets"):
        raise HTTPException(409, "Build the study model before drawing a transit site.")
    _, inspection = site_context(checked_boundary(project["boundary"]), project["assets"]).check(payload.boundary)
    return inspection


@router.post("/projects/{identifier}/configurations", status_code=202)
def configure_project(identifier: str, payload: Configure, projects: Projects, key: Key = None):
    return projects.submit(identifier, payload.version, "configure", payload.review.model_dump(), key)


@router.post("/projects/{identifier}/optimize", status_code=202)
def optimize_project(identifier: str, payload: Optimize, projects: Projects, key: Key = None):
    return projects.submit(identifier, payload.version, "optimize", {"strategy": payload.strategy}, key)


@router.get("/jobs/{identifier}")
def job_result(identifier: str, projects: Projects):
    return projects.job(identifier)


@router.get("/plans/{identifier}")
def plan_result(identifier: str, projects: Projects):
    return projects.plan(identifier)


@router.get("/plans/{identifier}/verification")
def plan_verification(identifier: str, projects: Projects):
    return projects.plan(identifier)["verification"]


@router.post("/plans/{identifier}/replan", status_code=202)
def replan(identifier: str, payload: Shock, projects: Projects, key: Key = None):
    parent = projects.plan(identifier)
    if parent["parent_id"]:
        raise HTTPException(409, "A construction cost shock starts from an unmodified original plan.")
    return projects.submit(parent["project_id"], parent["project_version"], "replan",
                           {"parent_id": identifier, "shock": payload.model_dump(), "strategy": parent["strategy"]}, key)


@router.get("/imagery/{key}")
def imagery(key: str, projects: Projects):
    if re.fullmatch(r"[a-f0-9]{64}", key):
        path = projects.root / "satellite" / key / "crop.png"
        if path.is_file():
            return FileResponse(path, media_type="image/png")
    raise HTTPException(404, "Satellite crop unavailable.")


@lru_cache(maxsize=64)
def search_locations(query):
    global last_search
    with search_lock:
        sleep(max(0, 1 - (monotonic() - last_search)))
        last_search = monotonic()
        try:
            response = requests.get("https://nominatim.openstreetmap.org/search",
                                    params={"q": query, "limit": 5, "format": "jsonv2"},
                                    headers={"User-Agent": USER_AGENT}, timeout=(4, 6))
            response.raise_for_status()
            return [{"label": row["display_name"], "latitude": float(row["lat"]), "longitude": float(row["lon"])}
                    for row in response.json()[:5]]
        except (requests.RequestException, ValueError) as error:
            raise HTTPException(503, "Location search is unavailable. Use coordinates or the map.") from error


@router.get("/locations")
def locations(q: Annotated[str, Query(min_length=3, max_length=80)]):
    return search_locations(" ".join(q.split()))
