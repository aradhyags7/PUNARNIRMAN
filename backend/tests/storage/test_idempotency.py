"""Idempotency: duplicate submissions, redelivery and immutable outcomes."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor

import pytest

from app.schemas import SolverStatus
from app.storage import (
    DatasetConflictError,
    DatasetNotFoundError,
    IdempotencyConflictError,
    InvalidTransitionError,
    JobConflictError,
    JobState,
    ResultConflictError,
    ScenarioConflictError,
)
from tests.storage.conftest import (
    make_plan,
    make_scenario,
    make_schedule,
    make_verification,
)


def test_repeated_submission_returns_same_job(job_repo, stored_scenario):
    first, created_first = job_repo.create_or_get(
        scenario_id=stored_scenario.scenario_id, idempotency_key="submit-1"
    )
    second, created_second = job_repo.create_or_get(
        scenario_id=stored_scenario.scenario_id, idempotency_key="submit-1"
    )

    assert created_first is True
    assert created_second is False
    assert first.job_id == second.job_id
    assert job_repo.count() == 1


def test_same_key_different_scenario_is_rejected(
    job_repo, scenario_repo, stored_scenario
):
    other = make_scenario(scenario_id="SYNTH_STORAGE_2", name="Other")
    scenario_repo.save(other)

    job_repo.create_or_get(
        scenario_id=stored_scenario.scenario_id, idempotency_key="submit-1"
    )
    with pytest.raises(IdempotencyConflictError):
        job_repo.create_or_get(
            scenario_id=other.scenario_id, idempotency_key="submit-1"
        )


def test_same_key_different_preset_is_rejected(job_repo, stored_scenario):
    job_repo.create_or_get(
        scenario_id=stored_scenario.scenario_id,
        preset="balanced",
        idempotency_key="submit-1",
    )
    with pytest.raises(IdempotencyConflictError):
        job_repo.create_or_get(
            scenario_id=stored_scenario.scenario_id,
            preset="economic",
            idempotency_key="submit-1",
        )


def test_same_key_different_explicit_job_id_is_rejected(
    job_repo, stored_scenario
):
    job_repo.create_or_get(
        scenario_id=stored_scenario.scenario_id,
        job_id="JOB_1",
        idempotency_key="submit-1",
    )
    with pytest.raises(IdempotencyConflictError):
        job_repo.create_or_get(
            scenario_id=stored_scenario.scenario_id,
            job_id="JOB_2",
            idempotency_key="submit-1",
        )


def test_idempotency_key_survives_lifecycle(job_repo, stored_scenario):
    job = job_repo.create_or_get(
        scenario_id=stored_scenario.scenario_id, idempotency_key="submit-1"
    )[0]
    job_repo.mark_queued(job.job_id)
    job_repo.start(job.job_id, expected_attempt=0)
    job_repo.begin_verification(job.job_id, attempt=1)
    completed = job_repo.complete(
        job.job_id,
        "PLAN_1",
        solver_status=SolverStatus.OPTIMAL,
        attempt=1,
    )

    again, created = job_repo.create_or_get(
        scenario_id=stored_scenario.scenario_id, idempotency_key="submit-1"
    )
    assert created is False
    assert again == completed
    assert again.status is JobState.COMPLETED


def test_concurrent_submissions_create_one_job(job_repo, stored_scenario):
    def submit():
        return job_repo.create_or_get(
            scenario_id=stored_scenario.scenario_id,
            idempotency_key="submit-concurrent",
        )[0].job_id

    with ThreadPoolExecutor(max_workers=4) as pool:
        job_ids = list(pool.map(lambda _: submit(), range(8)))

    assert len(set(job_ids)) == 1
    assert job_repo.count() == 1


def test_explicit_duplicate_job_id_is_rejected(job_repo, stored_scenario):
    job_repo.create(
        scenario_id=stored_scenario.scenario_id, job_id="JOB_FIXED"
    )
    with pytest.raises(JobConflictError):
        job_repo.create(
            scenario_id=stored_scenario.scenario_id, job_id="JOB_FIXED"
        )


def test_scenario_save_is_idempotent(scenario_repo, scenario):
    first, created_first = scenario_repo.save(scenario)
    second, created_second = scenario_repo.save(scenario)
    assert created_first is True
    assert created_second is False
    assert first == second


def test_scenario_content_conflict_is_rejected(scenario_repo, scenario):
    scenario_repo.save(scenario)
    changed = make_scenario(
        scenario_id=scenario.scenario_id, name="Changed name"
    )
    with pytest.raises(ScenarioConflictError):
        scenario_repo.save(changed)


def test_dataset_registration_is_idempotent(scenario_repo):
    kwargs = {
        "kind": "geospatial",
        "object_key": "datasets/D1/blocks.geojson",
        "content_sha256": "a" * 64,
        "size_bytes": 128,
        "metadata": {"crs": "EPSG:4326"},
    }
    first, created_first = scenario_repo.register_dataset("D1", **kwargs)
    second, created_second = scenario_repo.register_dataset("D1", **kwargs)

    assert created_first is True
    assert created_second is False
    assert first == second

    with pytest.raises(DatasetConflictError):
        scenario_repo.register_dataset(
            "D1",
            **{**kwargs, "object_key": "datasets/D1/other.geojson"},
        )


def test_scenario_dataset_reference(scenario_repo, scenario):
    scenario_repo.register_dataset(
        "D1",
        kind="geospatial",
        object_key="datasets/D1/blocks.geojson",
        content_sha256="b" * 64,
        size_bytes=10,
    )
    record, created = scenario_repo.save(scenario, dataset_id="D1")
    assert created is True
    assert record.dataset_id == "D1"

    again, created_again = scenario_repo.save(scenario, dataset_id="D1")
    assert created_again is False
    assert again.dataset_id == "D1"

    with pytest.raises(DatasetNotFoundError):
        scenario_repo.save(
            make_scenario(scenario_id="SYNTH_STORAGE_2", name="Other"),
            dataset_id="MISSING",
        )


def test_duplicate_result_save_returns_existing(
    result_repo, verifying_job, plan, schedule, verification
):
    first, created_first = result_repo.save_result(
        job_id=verifying_job.job_id,
        plan=plan,
        schedule=schedule,
        verification=verification,
    )
    second, created_second = result_repo.save_result(
        job_id=verifying_job.job_id,
        plan=plan,
        schedule=schedule,
        verification=verification,
    )
    assert created_first is True
    assert created_second is False
    assert first.result_id == second.result_id


def test_redelivery_after_completion_cannot_overwrite(
    result_repo,
    job_repo,
    verifying_job,
    plan,
    schedule,
    verification,
):
    result_repo.save_result(
        job_id=verifying_job.job_id,
        plan=plan,
        schedule=schedule,
        verification=verification,
    )
    job = job_repo.complete(
        verifying_job.job_id,
        plan.plan_id,
        solver_status=SolverStatus.OPTIMAL,
        attempt=1,
    )
    assert job.status is JobState.COMPLETED

    # A late failure from the same (now finished) attempt is rejected.
    with pytest.raises(InvalidTransitionError):
        job_repo.fail(verifying_job.job_id, "late failure", attempt=1)

    # A queue redelivery may re-save the identical result; it is a no-op.
    again, created = result_repo.save_result(
        job_id=verifying_job.job_id,
        plan=plan,
        schedule=schedule,
        verification=verification,
    )
    assert created is False
    assert result_repo.load_plan(verifying_job.job_id) == plan
    assert job_repo.get_required(verifying_job.job_id).status is JobState.COMPLETED


def test_conflicting_redelivery_is_rejected_without_overwriting(
    result_repo,
    stored_scenario,
    verifying_job,
    plan,
    schedule,
    verification,
):
    result_repo.save_result(
        job_id=verifying_job.job_id,
        plan=plan,
        schedule=schedule,
        verification=verification,
    )

    other_plan = make_plan(
        scenario=stored_scenario,
        job_id=verifying_job.job_id,
        plan_id="PLAN_REDELIVERY_2",
    )
    with pytest.raises(ResultConflictError):
        result_repo.save_result(
            job_id=verifying_job.job_id,
            plan=other_plan,
            schedule=make_schedule(scenario=stored_scenario),
            verification=make_verification(
                scenario=stored_scenario, plan_id=other_plan.plan_id
            ),
        )

    assert result_repo.load_plan(verifying_job.job_id) == plan


def test_concurrent_result_saves_are_idempotent(
    result_repo, verifying_job, plan, schedule, verification
):
    def save():
        return result_repo.save_result(
            job_id=verifying_job.job_id,
            plan=plan,
            schedule=schedule,
            verification=verification,
        )

    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda _: save(), range(6)))

    result_ids = {record.result_id for record, _ in results}
    assert len(result_ids) == 1
    assert sum(1 for _, created in results if created) == 1
