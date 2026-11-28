"""Result repository: documents, references, verification and conflicts."""

from __future__ import annotations

import pytest

from app.schemas import (
    ScheduleItem,
    SolverStatus,
    VerificationVerdict,
)
from app.storage import (
    InvalidTransitionError,
    JobNotFoundError,
    ObjectNotFoundError,
    ResultConflictError,
    ResultConsistencyError,
    ResultNotFoundError,
)
from tests.storage.conftest import (
    make_plan,
    make_schedule,
    make_scenario,
    make_verification,
)


def test_save_and_load_round_trip(
    result_repo, object_storage, verifying_job, plan, schedule, verification
):
    record, created = result_repo.save_result(
        job_id=verifying_job.job_id,
        plan=plan,
        schedule=schedule,
        verification=verification,
    )

    assert created is True
    assert record.job_id == verifying_job.job_id
    assert record.plan_id == plan.plan_id
    assert record.scenario_id == plan.scenario_id
    assert record.verification_status is VerificationVerdict.ACCEPTED
    assert record.solver_status is SolverStatus.OPTIMAL
    assert record.financial_summary is not None
    assert (
        record.financial_summary["final_cash_balance_inr"]
        == plan.metrics.final_cash_balance_inr
    )
    assert len(record.plan_sha256) == 64
    assert len(record.schedule_sha256) == 64
    assert len(record.verification_sha256) == 64
    assert record.financial_report_key is None

    assert object_storage.exists(record.plan_key)
    assert object_storage.exists(record.schedule_key)
    assert object_storage.exists(record.verification_key)

    assert result_repo.load_plan(verifying_job.job_id) == plan
    assert result_repo.load_schedule(verifying_job.job_id) == schedule
    assert result_repo.load_verification(verifying_job.job_id) == verification
    assert result_repo.load_financial_report(verifying_job.job_id) is None


def test_financial_report_round_trip(
    result_repo, verifying_job, plan, schedule, verification
):
    report = {
        "scenario_id": plan.scenario_id,
        "totals": {"total_construction_cost_inr": 0},
    }
    record, _ = result_repo.save_result(
        job_id=verifying_job.job_id,
        plan=plan,
        schedule=schedule,
        verification=verification,
        financial_report=report,
    )
    assert record.financial_report_key is not None
    assert record.financial_report_sha256 is not None
    assert result_repo.load_financial_report(verifying_job.job_id) == report


def test_rejected_verification_is_persisted(
    result_repo, stored_scenario, verifying_job, plan, schedule
):
    rejected = make_verification(
        scenario=stored_scenario,
        plan_id=plan.plan_id,
        verdict=VerificationVerdict.REJECTED,
    )
    record, _ = result_repo.save_result(
        job_id=verifying_job.job_id,
        plan=plan,
        schedule=schedule,
        verification=rejected,
    )
    assert record.verification_status is VerificationVerdict.REJECTED
    assert result_repo.load_verification(verifying_job.job_id) == rejected


def test_duplicate_save_is_idempotent(
    result_repo, object_storage, verifying_job, plan, schedule, verification
):
    first, created_first = result_repo.save_result(
        job_id=verifying_job.job_id,
        plan=plan,
        schedule=schedule,
        verification=verification,
    )
    keys_before = object_storage.list_keys()

    second, created_second = result_repo.save_result(
        job_id=verifying_job.job_id,
        plan=plan,
        schedule=schedule,
        verification=verification,
    )

    assert created_first is True
    assert created_second is False
    assert first.result_id == second.result_id
    assert object_storage.list_keys() == keys_before


def test_conflicting_result_is_rejected(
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
        plan_id="PLAN_STORAGE_2",
    )
    other_schedule = make_schedule(scenario=stored_scenario)
    other_verification = make_verification(
        scenario=stored_scenario, plan_id=other_plan.plan_id
    )

    with pytest.raises(ResultConflictError):
        result_repo.save_result(
            job_id=verifying_job.job_id,
            plan=other_plan,
            schedule=other_schedule,
            verification=other_verification,
        )

    assert result_repo.load_plan(verifying_job.job_id) == plan


@pytest.mark.parametrize(
    "mutate",
    [
        "plan_job",
        "verification_plan",
        "schedule_scenario",
        "schedule_status",
        "schedule_items",
        "financial_scenario",
    ],
)
def test_consistency_validation(
    result_repo,
    stored_scenario,
    verifying_job,
    plan,
    schedule,
    verification,
    mutate,
):
    financial_report = None
    if mutate == "plan_job":
        plan = make_plan(
            scenario=stored_scenario,
            job_id="OTHER_JOB",
            plan_id=plan.plan_id,
        )
    elif mutate == "verification_plan":
        verification = make_verification(
            scenario=stored_scenario, plan_id="OTHER_PLAN"
        )
    elif mutate == "schedule_scenario":
        other = make_scenario(scenario_id="OTHER_SCENARIO")
        schedule = make_schedule(scenario=other)
    elif mutate == "schedule_status":
        schedule = make_schedule(
            scenario=stored_scenario, solver_status=SolverStatus.FEASIBLE
        )
    elif mutate == "schedule_items":
        plan = plan.model_copy(
            update={
                "schedule": [
                    ScheduleItem(
                        block_id="B1",
                        configuration_id="C1",
                        start_period=0,
                        completion_period=2,
                    )
                ]
            }
        )
    elif mutate == "financial_scenario":
        financial_report = {"scenario_id": "OTHER_SCENARIO"}

    with pytest.raises(ResultConsistencyError):
        result_repo.save_result(
            job_id=verifying_job.job_id,
            plan=plan,
            schedule=schedule,
            verification=verification,
            financial_report=financial_report,
        )


def test_result_requires_verifying_job(
    result_repo, stored_scenario, job_repo, plan, schedule, verification
):
    job = job_repo.create(scenario_id=stored_scenario.scenario_id)
    plan = make_plan(
        scenario=stored_scenario, job_id=job.job_id, plan_id=plan.plan_id
    )
    verification = make_verification(
        scenario=stored_scenario, plan_id=plan.plan_id
    )
    with pytest.raises(InvalidTransitionError):
        result_repo.save_result(
            job_id=job.job_id,
            plan=plan,
            schedule=schedule,
            verification=verification,
        )


def test_result_requires_existing_job(
    result_repo, stored_scenario, plan, schedule, verification
):
    plan = make_plan(
        scenario=stored_scenario, job_id="MISSING_JOB", plan_id=plan.plan_id
    )
    verification = make_verification(
        scenario=stored_scenario, plan_id=plan.plan_id
    )
    with pytest.raises(JobNotFoundError):
        result_repo.save_result(
            job_id="MISSING_JOB",
            plan=plan,
            schedule=schedule,
            verification=verification,
        )


def test_completed_job_accepts_only_the_same_result(
    result_repo,
    job_repo,
    stored_scenario,
    verifying_job,
    plan,
    schedule,
    verification,
):
    record, _ = result_repo.save_result(
        job_id=verifying_job.job_id,
        plan=plan,
        schedule=schedule,
        verification=verification,
    )
    job_repo.complete(
        verifying_job.job_id,
        plan.plan_id,
        solver_status=SolverStatus.OPTIMAL,
        attempt=1,
    )

    again, created = result_repo.save_result(
        job_id=verifying_job.job_id,
        plan=plan,
        schedule=schedule,
        verification=verification,
    )
    assert again.result_id == record.result_id
    assert created is False

    other_plan = make_plan(
        scenario=stored_scenario,
        job_id=verifying_job.job_id,
        plan_id="PLAN_OTHER",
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


def test_financial_summary_falls_back_to_plan_metrics(
    result_repo, stored_scenario, verifying_job, plan, schedule
):
    verification = make_verification(
        scenario=stored_scenario,
        plan_id=plan.plan_id,
        include_summary=False,
    )
    record, _ = result_repo.save_result(
        job_id=verifying_job.job_id,
        plan=plan,
        schedule=schedule,
        verification=verification,
    )
    assert record.financial_summary == plan.metrics.model_dump(mode="json")


def test_get_by_plan_id_and_list(
    result_repo, verifying_job, plan, schedule, verification
):
    record, _ = result_repo.save_result(
        job_id=verifying_job.job_id,
        plan=plan,
        schedule=schedule,
        verification=verification,
    )
    assert result_repo.get_by_plan_id(plan.plan_id) == record
    assert result_repo.get_by_plan_id("missing") is None
    assert result_repo.list_for_scenario(plan.scenario_id) == [record]
    assert result_repo.count_for_scenario(plan.scenario_id) == 1

    with pytest.raises(ValueError):
        result_repo.list_for_scenario(plan.scenario_id, limit=0)
    with pytest.raises(ValueError):
        result_repo.list_for_scenario(plan.scenario_id, offset=-1)


def test_missing_result_raises(result_repo):
    assert result_repo.get("missing") is None
    with pytest.raises(ResultNotFoundError):
        result_repo.get_required("missing")


def test_missing_object_raises(
    result_repo, object_storage, verifying_job, plan, schedule, verification
):
    record, _ = result_repo.save_result(
        job_id=verifying_job.job_id,
        plan=plan,
        schedule=schedule,
        verification=verification,
    )
    object_storage.delete(record.plan_key)
    with pytest.raises(ObjectNotFoundError):
        result_repo.load_plan(verifying_job.job_id)
