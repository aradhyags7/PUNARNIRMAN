"""Shared builders and fixtures for the persistence test suite."""

from __future__ import annotations

import pytest

from app.schemas import (
    Block,
    BlockConfiguration,
    FinancePolicy,
    FinancialVerificationSummary,
    HousingCounts,
    LandStatus,
    PlanMetrics,
    PlanResult,
    ProvenanceRecord,
    ScheduleResult,
    Scenario,
    SolverStatus,
    VerificationCheck,
    VerificationReport,
    VerificationVerdict,
)
from app.storage import (
    Database,
    JobRepository,
    LocalObjectStorage,
    ResultRepository,
    ScenarioRepository,
)


def make_scenario(
    *,
    scenario_id: str = "SYNTH_STORAGE",
    name: str = "Storage test scenario",
    horizon_periods: int = 4,
    initial_capital_inr: int = 100_000_000,
) -> Scenario:
    provenance = ProvenanceRecord(
        id="PROV-STORAGE-1",
        category="synthetic",
        source_name="storage test fixture",
        method="hand-authored test data",
    )
    configuration = BlockConfiguration(
        configuration_id="C1",
        duration_periods=2,
        crew_requirement=1,
        rehab_capacity=HousingCounts(standard=10, accessible=2, livelihood=1),
        total_cost_inr=40_000_000,
        sale_revenue_inr=57_000_000,
        provenance_ref="PROV-STORAGE-1",
    )
    block = Block(
        block_id="B1",
        land_status=LandStatus.SCENARIO_APPROVED,
        required_redevelopment=True,
        existing_households=HousingCounts(
            standard=10, accessible=2, livelihood=1
        ),
        provenance_ref="PROV-STORAGE-1",
        configurations=[configuration],
    )
    return Scenario(
        schema_version="1.0",
        scenario_id=scenario_id,
        name=name,
        horizon_periods=horizon_periods,
        initial_capital_inr=initial_capital_inr,
        max_parallel_crews=4,
        starter_housing=HousingCounts(standard=20, accessible=10, livelihood=5),
        finance_policy=FinancePolicy(
            construction_payment="upfront", sale_revenue_lag_periods=1
        ),
        blocks=[block],
        provenance=[provenance],
    )


def make_plan(
    *,
    scenario: Scenario,
    job_id: str,
    plan_id: str = "PLAN_STORAGE_1",
    solver_status: SolverStatus = SolverStatus.OPTIMAL,
) -> PlanResult:
    return PlanResult(
        plan_id=plan_id,
        scenario_id=scenario.scenario_id,
        job_id=job_id,
        solver_status=solver_status,
        schedule=[],
        metrics=PlanMetrics(
            total_cost_inr=0,
            makespan_periods=0,
            total_livelihood_penalty=0,
            realized_revenue_within_horizon_inr=0,
            pending_revenue_after_horizon_inr=0,
            final_cash_balance_inr=scenario.initial_capital_inr,
            min_cash_balance_inr=scenario.initial_capital_inr,
        ),
        period_states=[],
    )


def make_schedule(
    *,
    scenario: Scenario,
    solver_status: SolverStatus = SolverStatus.OPTIMAL,
) -> ScheduleResult:
    return ScheduleResult(
        scenario_id=scenario.scenario_id,
        status=solver_status,
        schedule=[],
    )


def make_verification(
    *,
    scenario: Scenario,
    plan_id: str,
    verdict: VerificationVerdict = VerificationVerdict.ACCEPTED,
    include_summary: bool = True,
) -> VerificationReport:
    passed = verdict is VerificationVerdict.ACCEPTED
    summary = (
        FinancialVerificationSummary(
            initial_capital_inr=scenario.initial_capital_inr,
            total_cost_inr=0,
            total_projected_revenue_inr=0,
            realized_revenue_within_horizon_inr=0,
            pending_revenue_after_horizon_inr=0,
            final_cash_balance_inr=scenario.initial_capital_inr,
            min_cash_balance_inr=scenario.initial_capital_inr,
            cash_nonnegative_all_periods=True,
        )
        if include_summary
        else None
    )
    return VerificationReport(
        plan_id=plan_id,
        scenario_id=scenario.scenario_id,
        verdict=verdict,
        checks=[
            VerificationCheck(
                check_id="CHECK-1",
                constraint_ref="4.1",
                passed=passed,
                message=None if passed else "synthetic failure",
            )
        ],
        discrepancies=[] if passed else ["synthetic failure"],
        financial_summary=summary,
    )


@pytest.fixture
def db(tmp_path):
    database = Database(tmp_path / "storage.db")
    database.initialize()
    yield database
    database.close()


@pytest.fixture
def scenario() -> Scenario:
    return make_scenario()


@pytest.fixture
def scenario_repo(db) -> ScenarioRepository:
    return ScenarioRepository(db)


@pytest.fixture
def job_repo(db) -> JobRepository:
    return JobRepository(db)


@pytest.fixture
def object_storage(tmp_path) -> LocalObjectStorage:
    return LocalObjectStorage(tmp_path / "objects")


@pytest.fixture
def result_repo(db, object_storage) -> ResultRepository:
    return ResultRepository(db, object_storage)


@pytest.fixture
def stored_scenario(scenario_repo, scenario) -> Scenario:
    scenario_repo.save(scenario)
    return scenario


@pytest.fixture
def verifying_job(job_repo, stored_scenario):
    job = job_repo.create(scenario_id=stored_scenario.scenario_id)
    job_repo.mark_queued(job.job_id)
    job_repo.start(job.job_id, expected_attempt=0)
    return job_repo.begin_verification(job.job_id, attempt=1)


@pytest.fixture
def plan(verifying_job, stored_scenario) -> PlanResult:
    return make_plan(
        scenario=stored_scenario, job_id=verifying_job.job_id
    )


@pytest.fixture
def schedule(stored_scenario) -> ScheduleResult:
    return make_schedule(scenario=stored_scenario)


@pytest.fixture
def verification(stored_scenario, plan) -> VerificationReport:
    return make_verification(
        scenario=stored_scenario, plan_id=plan.plan_id
    )
