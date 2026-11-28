"""Job repository: lifecycle, transitions, attempts and idempotent reads."""

from __future__ import annotations

import pytest

from app.schemas import JobStatus, SolverStatus
from app.storage import (
    InvalidTransitionError,
    JobNotFoundError,
    JobRecord,
    JobState,
    ScenarioNotFoundError,
    StaleAttemptError,
)
from tests.storage.conftest import make_scenario


def _completed_job(job_repo, scenario_id: str, *, plan_id: str = "PLAN_1"):
    job = job_repo.create(scenario_id=scenario_id)
    job_repo.mark_queued(job.job_id)
    job_repo.start(job.job_id, expected_attempt=0)
    job_repo.begin_verification(job.job_id, attempt=1)
    return job_repo.complete(
        job.job_id,
        plan_id,
        solver_status=SolverStatus.OPTIMAL,
        attempt=1,
    )


def test_create_pending_job(job_repo, stored_scenario):
    job = job_repo.create(scenario_id=stored_scenario.scenario_id, preset="economic")

    assert job.status is JobState.PENDING
    assert job.preset == "economic"
    assert job.attempts == 0
    assert job.max_attempts == 3
    assert job.created_at == job.updated_at
    assert job.queued_at is None
    assert job.started_at is None
    assert job.finished_at is None
    assert job.plan_id is None

    public = job.to_public_job()
    assert public.status is JobStatus.QUEUED
    assert public.plan_id is None


def test_create_requires_existing_scenario(job_repo):
    with pytest.raises(ScenarioNotFoundError):
        job_repo.create(scenario_id="MISSING")


@pytest.mark.parametrize(
    "kwargs",
    [
        {"scenario_id": "S", "preset": "cost"},
        {"scenario_id": "S", "max_attempts": 0},
        {"scenario_id": ""},
        {"scenario_id": "S", "idempotency_key": "  "},
    ],
)
def test_create_validates_inputs(job_repo, kwargs):
    with pytest.raises(ValueError):
        job_repo.create(**kwargs)


def test_full_lifecycle(job_repo, stored_scenario):
    job = job_repo.create(scenario_id=stored_scenario.scenario_id)

    job = job_repo.mark_queued(job.job_id)
    assert job.status is JobState.QUEUED
    assert job.queued_at is not None

    job = job_repo.start(job.job_id, expected_attempt=0)
    assert job.status is JobState.RUNNING
    assert job.attempts == 1
    assert job.started_at is not None

    job = job_repo.begin_verification(job.job_id, attempt=1)
    assert job.status is JobState.VERIFYING

    job = job_repo.complete(
        job.job_id,
        "PLAN_1",
        solver_status=SolverStatus.OPTIMAL,
        attempt=1,
    )
    assert job.status is JobState.COMPLETED
    assert job.plan_id == "PLAN_1"
    assert job.solver_status is SolverStatus.OPTIMAL
    assert job.finished_at is not None

    public = job.to_public_job()
    assert public.status is JobStatus.SUCCEEDED
    assert public.plan_id == "PLAN_1"


def test_mark_queued_is_idempotent(job_repo, stored_scenario):
    job = job_repo.create(scenario_id=stored_scenario.scenario_id)
    first = job_repo.mark_queued(job.job_id)
    second = job_repo.mark_queued(job.job_id)
    assert first == second


def test_start_requires_queued_state(job_repo, stored_scenario):
    job = job_repo.create(scenario_id=stored_scenario.scenario_id)
    with pytest.raises(InvalidTransitionError):
        job_repo.start(job.job_id)


def test_begin_verification_requires_running_state(job_repo, stored_scenario):
    job = job_repo.create(scenario_id=stored_scenario.scenario_id)
    job_repo.mark_queued(job.job_id)
    with pytest.raises(InvalidTransitionError):
        job_repo.begin_verification(job.job_id, attempt=0)


def test_complete_requires_verifying_state(job_repo, stored_scenario):
    job = job_repo.create(scenario_id=stored_scenario.scenario_id)
    job_repo.mark_queued(job.job_id)
    job_repo.start(job.job_id, expected_attempt=0)
    with pytest.raises(InvalidTransitionError):
        job_repo.complete(
            job.job_id,
            "PLAN_1",
            solver_status=SolverStatus.OPTIMAL,
            attempt=1,
        )


def test_complete_validates_arguments(job_repo, stored_scenario):
    job = job_repo.create(scenario_id=stored_scenario.scenario_id)
    job_repo.mark_queued(job.job_id)
    job_repo.start(job.job_id, expected_attempt=0)
    job_repo.begin_verification(job.job_id, attempt=1)

    with pytest.raises(ValueError):
        job_repo.complete(
            job.job_id, "", solver_status=SolverStatus.OPTIMAL, attempt=1
        )
    with pytest.raises(ValueError):
        job_repo.complete(
            job.job_id, "PLAN_1", solver_status="BOGUS", attempt=1
        )


def test_completed_job_is_immutable(job_repo, stored_scenario):
    job = _completed_job(job_repo, stored_scenario.scenario_id)

    with pytest.raises(InvalidTransitionError):
        job_repo.fail(job.job_id, "late failure", attempt=1)
    with pytest.raises(InvalidTransitionError):
        job_repo.requeue(job.job_id, expected_attempt=1)
    with pytest.raises(InvalidTransitionError):
        job_repo.mark_queued(job.job_id)
    with pytest.raises(InvalidTransitionError):
        job_repo.start(job.job_id)
    with pytest.raises(InvalidTransitionError):
        job_repo.complete(
            job.job_id,
            "PLAN_OTHER",
            solver_status=SolverStatus.OPTIMAL,
            attempt=1,
        )

    assert job_repo.get_required(job.job_id).status is JobState.COMPLETED


def test_complete_is_idempotent_for_same_plan(job_repo, stored_scenario):
    job = _completed_job(job_repo, stored_scenario.scenario_id)
    again = job_repo.complete(
        job.job_id,
        "PLAN_1",
        solver_status=SolverStatus.OPTIMAL,
        attempt=1,
    )
    assert again == job


def test_stale_attempt_cannot_mutate_job(job_repo, stored_scenario):
    job = job_repo.create(scenario_id=stored_scenario.scenario_id)
    job_repo.mark_queued(job.job_id)
    job = job_repo.start(job.job_id, expected_attempt=0)

    with pytest.raises(StaleAttemptError):
        job_repo.fail(job.job_id, "stale", attempt=0)
    with pytest.raises(StaleAttemptError):
        job_repo.begin_verification(job.job_id, attempt=2)
    with pytest.raises(StaleAttemptError):
        job_repo.complete(
            job.job_id,
            "PLAN_1",
            solver_status=SolverStatus.OPTIMAL,
            attempt=0,
        )

    assert job_repo.get_required(job.job_id).status is JobState.RUNNING


def test_failure_and_retry_budget(job_repo, stored_scenario):
    job = job_repo.create(
        scenario_id=stored_scenario.scenario_id, max_attempts=2
    )
    job_repo.mark_queued(job.job_id)
    job_repo.start(job.job_id, expected_attempt=0)

    job = job_repo.fail(
        job.job_id, "transient", code="E_TRANSIENT", attempt=1
    )
    assert job.status is JobState.FAILED
    assert job.error_code == "E_TRANSIENT"
    assert job.error_message == "transient"
    assert job.finished_at is not None

    job = job_repo.requeue(job.job_id, expected_attempt=1)
    assert job.status is JobState.QUEUED
    assert job.error_code is None
    assert job.error_message is None
    assert job.finished_at is None

    job = job_repo.start(job.job_id, expected_attempt=1)
    assert job.attempts == 2
    job = job_repo.fail(job.job_id, "again", attempt=2)

    with pytest.raises(InvalidTransitionError):
        job_repo.requeue(job.job_id, expected_attempt=2)


def test_pending_job_can_fail_and_requeue(job_repo, stored_scenario):
    job = job_repo.create(scenario_id=stored_scenario.scenario_id)
    job = job_repo.fail(job.job_id, "dispatch failed")
    assert job.status is JobState.FAILED
    assert job.attempts == 0
    assert job.to_public_job().status is JobStatus.FAILED

    job = job_repo.requeue(job.job_id)
    assert job.status is JobState.QUEUED
    job = job_repo.start(job.job_id, expected_attempt=0)
    assert job.attempts == 1


def test_fail_is_idempotent_for_same_error(job_repo, stored_scenario):
    job = job_repo.create(scenario_id=stored_scenario.scenario_id)
    first = job_repo.fail(job.job_id, "boom", code="E1")
    second = job_repo.fail(job.job_id, "boom", code="E1")
    assert first == second

    with pytest.raises(InvalidTransitionError):
        job_repo.fail(job.job_id, "different", code="E1")


def test_fail_requires_message(job_repo, stored_scenario):
    job = job_repo.create(scenario_id=stored_scenario.scenario_id)
    with pytest.raises(ValueError):
        job_repo.fail(job.job_id, "  ")


def test_get_list_and_count(job_repo, scenario_repo, stored_scenario):
    second_scenario = make_scenario(
        scenario_id="SYNTH_STORAGE_2", name="Second scenario"
    )
    scenario_repo.save(second_scenario)

    first = job_repo.create(scenario_id=stored_scenario.scenario_id)
    second = job_repo.create(scenario_id=second_scenario.scenario_id)
    job_repo.mark_queued(second.job_id)

    assert job_repo.count() == 2
    assert job_repo.count(status=JobState.QUEUED) == 1
    assert job_repo.count(scenario_id=stored_scenario.scenario_id) == 1

    queued = job_repo.list(status=JobState.QUEUED)
    assert [job.job_id for job in queued] == [second.job_id]

    by_scenario = job_repo.list(scenario_id=stored_scenario.scenario_id)
    assert [job.job_id for job in by_scenario] == [first.job_id]

    assert job_repo.get("missing") is None
    with pytest.raises(JobNotFoundError):
        job_repo.get_required("missing")


def test_list_validates_pagination(job_repo):
    with pytest.raises(ValueError):
        job_repo.list(limit=0)
    with pytest.raises(ValueError):
        job_repo.list(offset=-1)


def test_get_by_idempotency_key(job_repo, stored_scenario):
    job = job_repo.create(
        scenario_id=stored_scenario.scenario_id, idempotency_key="key-1"
    )
    assert job_repo.get_by_idempotency_key("key-1") == job
    assert job_repo.get_by_idempotency_key("missing") is None


@pytest.mark.parametrize(
    ("state", "expected"),
    [
        (JobState.PENDING, JobStatus.QUEUED),
        (JobState.QUEUED, JobStatus.QUEUED),
        (JobState.RUNNING, JobStatus.RUNNING),
        (JobState.VERIFYING, JobStatus.RUNNING),
        (JobState.COMPLETED, JobStatus.SUCCEEDED),
        (JobState.FAILED, JobStatus.FAILED),
    ],
)
def test_public_status_mapping(state, expected):
    completed = state is JobState.COMPLETED
    failed = state is JobState.FAILED
    record = JobRecord(
        job_id="J1",
        scenario_id="S1",
        preset="balanced",
        idempotency_key=None,
        status=state,
        solver_status=SolverStatus.OPTIMAL if completed else None,
        plan_id="PLAN_1" if completed else None,
        error_code="E1" if failed else None,
        error_message="failed" if failed else None,
        attempts=1,
        max_attempts=3,
        created_at="t0",
        updated_at="t0",
        queued_at=None,
        started_at=None,
        finished_at=None,
    )
    assert record.to_public_job().status is expected
