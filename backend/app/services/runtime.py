"""Shared resource lifetime for API and worker processes."""

from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
from typing import Iterator

from app.config import Settings
from app.schemas import Scenario
from app.storage import Database, JobRepository, LocalObjectStorage, ResultRepository, S3ObjectStorage, ScenarioRepository
from app.storage.job_work import JobWork
from app.redevelopment.projects import ProjectStore


@dataclass(frozen=True)
class Runtime:
    settings: Settings
    scenarios: ScenarioRepository
    jobs: JobRepository
    work: JobWork
    results: ResultRepository
    projects: ProjectStore


@contextmanager
def open_runtime(settings: Settings, *, seed_catalog: bool = False) -> Iterator[Runtime]:
    storage = (
        S3ObjectStorage.from_env() if settings.object_storage == "s3"
        else LocalObjectStorage(settings.state_dir / "objects")
    )
    with Database(settings.database_path or settings.state_dir / "jobs.sqlite3") as database:
        scenarios = ScenarioRepository(database)
        jobs = JobRepository(database)
        if seed_catalog:
            for path in sorted(settings.scenarios_dir.glob("*.json")):
                scenarios.save(Scenario.model_validate_json(path.read_bytes()))
        yield Runtime(settings, scenarios, jobs, JobWork(database, jobs), ResultRepository(database, storage),
                      ProjectStore(database, settings.state_dir))
