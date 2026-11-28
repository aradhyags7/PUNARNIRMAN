"""Shared builders for the finance engine test suite."""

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
    Scenario,
)


def make_provenance() -> ProvenanceRecord:
    return ProvenanceRecord(
        id="PROV-TEST-1",
        category="synthetic",
        source_name="finance test fixture",
        method="hand-authored test data",
    )


def make_config(
    configuration_id: str = "C1",
    *,
    duration_periods: int = 4,
    total_cost_inr: int = 40_000_000,
    sale_revenue_inr: int = 57_000_000,
    livelihood_penalty: int = 0,
    crew_requirement: int = 2,
) -> BlockConfiguration:
    return BlockConfiguration(
        configuration_id=configuration_id,
        duration_periods=duration_periods,
        crew_requirement=crew_requirement,
        rehab_capacity=HousingCounts(standard=50, accessible=20, livelihood=10),
        total_cost_inr=total_cost_inr,
        sale_revenue_inr=sale_revenue_inr,
        livelihood_penalty=livelihood_penalty,
        provenance_ref="PROV-TEST-1",
    )


def make_block(
    block_id: str = "B1",
    *,
    configurations: list[BlockConfiguration] | None = None,
    required_redevelopment: bool = True,
) -> Block:
    return Block(
        block_id=block_id,
        land_status=LandStatus.SCENARIO_APPROVED,
        required_redevelopment=required_redevelopment,
        existing_households=HousingCounts(standard=20, accessible=5, livelihood=3),
        provenance_ref="PROV-TEST-1",
        configurations=configurations or [make_config()],
    )


def make_scenario(
    *,
    scenario_id: str = "S-FIN-1",
    blocks: list[Block] | None = None,
    horizon_periods: int = 6,
    initial_capital_inr: int = 100_000_000,
    sale_revenue_lag_periods: int = 1,
    max_parallel_crews: int = 4,
) -> Scenario:
    return Scenario(
        scenario_id=scenario_id,
        name="finance engine test scenario",
        horizon_periods=horizon_periods,
        initial_capital_inr=initial_capital_inr,
        max_parallel_crews=max_parallel_crews,
        starter_housing=HousingCounts(standard=10, accessible=0, livelihood=0),
        finance_policy=FinancePolicy(sale_revenue_lag_periods=sale_revenue_lag_periods),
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


@pytest.fixture
def simple_scenario() -> Scenario:
    """Horizon 6, K_0 = 100M, lag 1, one block B1 (C1: cost 40M, revenue 57M)."""
    return make_scenario()


@pytest.fixture
def simple_schedule() -> list[ScheduleItem]:
    """B1 starts at 0, completes at 4."""
    return [make_item()]
