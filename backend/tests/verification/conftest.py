"""Shared builders for the verification engine test suite."""

from __future__ import annotations

import pytest

from app.schemas import (
    Block,
    BlockConfiguration,
    FinancePolicy,
    HousingCounts,
    LandStatus,
    ProvenanceRecord,
    ScheduleItem,
    ScheduleResult,
    Scenario,
    SolverStatus,
)


def make_provenance() -> ProvenanceRecord:
    return ProvenanceRecord(
        id="PROV-VERIFY-1",
        category="synthetic",
        source_name="verification test fixture",
        method="hand-authored test data",
    )


def make_config(
    configuration_id: str = "C1",
    *,
    duration_periods: int = 4,
    crew_requirement: int = 2,
    rehab_capacity: tuple[int, int, int] = (10, 2, 1),
    total_cost_inr: int = 40_000_000,
    sale_revenue_inr: int = 57_000_000,
    livelihood_penalty: int = 0,
) -> BlockConfiguration:
    return BlockConfiguration(
        configuration_id=configuration_id,
        duration_periods=duration_periods,
        crew_requirement=crew_requirement,
        rehab_capacity=HousingCounts(
            standard=rehab_capacity[0],
            accessible=rehab_capacity[1],
            livelihood=rehab_capacity[2],
        ),
        total_cost_inr=total_cost_inr,
        sale_revenue_inr=sale_revenue_inr,
        livelihood_penalty=livelihood_penalty,
        provenance_ref="PROV-VERIFY-1",
    )


def make_block(
    block_id: str = "B1",
    *,
    households: tuple[int, int, int] = (10, 2, 1),
    configurations: list[BlockConfiguration] | None = None,
    required_redevelopment: bool = True,
) -> Block:
    return Block(
        block_id=block_id,
        land_status=LandStatus.SCENARIO_APPROVED,
        required_redevelopment=required_redevelopment,
        existing_households=HousingCounts(
            standard=households[0],
            accessible=households[1],
            livelihood=households[2],
        ),
        provenance_ref="PROV-VERIFY-1",
        configurations=configurations or [make_config()],
    )


def make_scenario(
    *,
    scenario_id: str = "SYNTH_VERIFY",
    horizon_periods: int = 6,
    initial_capital_inr: int = 100_000_000,
    max_parallel_crews: int = 4,
    starter_housing: tuple[int, int, int] = (20, 10, 5),
    sale_revenue_lag_periods: int = 1,
    blocks: list[Block] | None = None,
) -> Scenario:
    return Scenario(
        schema_version="1.0",
        scenario_id=scenario_id,
        name="Verification test scenario",
        horizon_periods=horizon_periods,
        initial_capital_inr=initial_capital_inr,
        max_parallel_crews=max_parallel_crews,
        starter_housing=HousingCounts(
            standard=starter_housing[0],
            accessible=starter_housing[1],
            livelihood=starter_housing[2],
        ),
        finance_policy=FinancePolicy(
            construction_payment="upfront",
            sale_revenue_lag_periods=sale_revenue_lag_periods,
        ),
        blocks=blocks or [make_block()],
        provenance=[make_provenance()],
    )


def make_item(
    block_id: str = "B1",
    configuration_id: str = "C1",
    *,
    start_period: int = 0,
    completion_period: int = 4,
) -> ScheduleItem:
    return ScheduleItem(
        block_id=block_id,
        configuration_id=configuration_id,
        start_period=start_period,
        completion_period=completion_period,
    )


def make_result(
    schedule: list[ScheduleItem],
    *,
    scenario_id: str = "SYNTH_VERIFY",
    status: SolverStatus = SolverStatus.OPTIMAL,
) -> ScheduleResult:
    return ScheduleResult(
        schema_version="1.0",
        scenario_id=scenario_id,
        status=status,
        schedule=schedule,
    )


@pytest.fixture
def valid_scenario() -> Scenario:
    return make_scenario()


@pytest.fixture
def valid_result() -> ScheduleResult:
    return make_result([make_item()])


@pytest.fixture
def valid_plan_id() -> str:
    return "PLAN_VERIFY_1"
