"""Canonical test fixtures for PUNARNIRMAN optimizer tests (Section 10 & 15)."""

from __future__ import annotations

from app.optimizer.contracts import (
    Block,
    BlockConfiguration,
    FinancePolicy,
    HousingCounts,
    LandStatus,
    ProvenanceRecord,
    Scenario,
)


def _synth_prov(prov_id: str = "SYNTHETIC_001", method: str = "Constructed test fixture") -> ProvenanceRecord:
    return ProvenanceRecord(
        id=prov_id,
        category="synthetic",
        source_name="PUNARNIRMAN Optimizer Test Fixture",
        dataset_version="1.0",
        method=method,
        limitations=["Synthetic fixture for mathematical and regression verification"],
    )


def fixture_a_housing_cascade() -> Scenario:
    """Section 15.2 Fixture A: Housing cascade (B -> D -> C -> A)."""
    return Scenario(
        scenario_id="TEST_CASCADE_001",
        name="Fixture A - Housing cascade",
        dataset_kind="synthetic",
        horizon_periods=6,
        initial_capital_inr=1_000_000_000,
        max_parallel_crews=1,
        starter_housing=HousingCounts(standard=80, accessible=0, livelihood=0),
        blocks=[
            Block(
                block_id="A",
                land_status=LandStatus.SCENARIO_APPROVED,
                required_redevelopment=True,
                existing_households=HousingCounts(standard=100, accessible=0, livelihood=0),
                provenance_ref="SYNTHETIC_001",
                configurations=[
                    BlockConfiguration(
                        configuration_id="A1",
                        duration_periods=1,
                        crew_requirement=1,
                        rehab_capacity=HousingCounts(standard=125, accessible=0, livelihood=0),
                        total_cost_inr=10_000_000,
                        sale_revenue_inr=0,
                        livelihood_penalty=1,
                        provenance_ref="SYNTHETIC_001",
                    )
                ],
            ),
            Block(
                block_id="B",
                land_status=LandStatus.SCENARIO_APPROVED,
                required_redevelopment=True,
                existing_households=HousingCounts(standard=80, accessible=0, livelihood=0),
                provenance_ref="SYNTHETIC_001",
                configurations=[
                    BlockConfiguration(
                        configuration_id="B1",
                        duration_periods=1,
                        crew_requirement=1,
                        rehab_capacity=HousingCounts(standard=200, accessible=0, livelihood=0),
                        total_cost_inr=10_000_000,
                        sale_revenue_inr=0,
                        livelihood_penalty=1,
                        provenance_ref="SYNTHETIC_001",
                    )
                ],
            ),
            Block(
                block_id="C",
                land_status=LandStatus.SCENARIO_APPROVED,
                required_redevelopment=True,
                existing_households=HousingCounts(standard=230, accessible=0, livelihood=0),
                provenance_ref="SYNTHETIC_001",
                configurations=[
                    BlockConfiguration(
                        configuration_id="C1",
                        duration_periods=1,
                        crew_requirement=1,
                        rehab_capacity=HousingCounts(standard=300, accessible=0, livelihood=0),
                        total_cost_inr=10_000_000,
                        sale_revenue_inr=0,
                        livelihood_penalty=1,
                        provenance_ref="SYNTHETIC_001",
                    )
                ],
            ),
            Block(
                block_id="D",
                land_status=LandStatus.SCENARIO_APPROVED,
                required_redevelopment=True,
                existing_households=HousingCounts(standard=150, accessible=0, livelihood=0),
                provenance_ref="SYNTHETIC_001",
                configurations=[
                    BlockConfiguration(
                        configuration_id="D1",
                        duration_periods=1,
                        crew_requirement=1,
                        rehab_capacity=HousingCounts(standard=190, accessible=0, livelihood=0),
                        total_cost_inr=10_000_000,
                        sale_revenue_inr=0,
                        livelihood_penalty=1,
                        provenance_ref="SYNTHETIC_001",
                    )
                ],
            ),
        ],
        provenance=[_synth_prov()],
    )


def fixture_b_financial_deadlock() -> Scenario:
    """Section 10 & 15.3 Canonical Financial Deadlock Fixture."""
    return Scenario(
        scenario_id="TEST_FINANCE_001",
        name="Financial deadlock fixture",
        dataset_kind="synthetic",
        horizon_periods=8,
        initial_capital_inr=60_000_000,
        max_parallel_crews=1,
        starter_housing=HousingCounts(standard=3, accessible=0, livelihood=0),
        finance_policy=FinancePolicy(construction_payment="upfront", sale_revenue_lag_periods=1),
        blocks=[
            Block(
                block_id="A",
                land_status=LandStatus.SCENARIO_APPROVED,
                required_redevelopment=True,
                existing_households=HousingCounts(standard=2, accessible=0, livelihood=0),
                provenance_ref="SYNTHETIC_001",
                configurations=[
                    BlockConfiguration(
                        configuration_id="A1",
                        duration_periods=1,
                        crew_requirement=1,
                        rehab_capacity=HousingCounts(standard=10, accessible=0, livelihood=0),
                        total_cost_inr=60_000_000,
                        sale_revenue_inr=0,
                        livelihood_penalty=0,
                        provenance_ref="SYNTHETIC_001",
                    )
                ],
            ),
            Block(
                block_id="B",
                land_status=LandStatus.SCENARIO_APPROVED,
                required_redevelopment=True,
                existing_households=HousingCounts(standard=3, accessible=0, livelihood=0),
                provenance_ref="SYNTHETIC_001",
                configurations=[
                    BlockConfiguration(
                        configuration_id="B1",
                        duration_periods=1,
                        crew_requirement=1,
                        rehab_capacity=HousingCounts(standard=5, accessible=0, livelihood=0),
                        total_cost_inr=40_000_000,
                        sale_revenue_inr=60_000_000,
                        livelihood_penalty=0,
                        provenance_ref="SYNTHETIC_001",
                    )
                ],
            ),
        ],
        provenance=[_synth_prov(method="Manually constructed counterexample")],
    )


def fixture_c_crew_bottleneck() -> Scenario:
    """Section 15.4 Fixture C: Two crews, 5 blocks with durations 2,2,2,3,3.

    Optimal makespan = 6 ({A(2), B(2), C(2)} on crew 1 and {D(3), E(3)} on crew 2).
    Smallest-occupied-first orders A(1), B(2), C(3), D(4), E(5):
      t=0: A(0..2), B(0..2)
      t=2: C(2..4), D(2..5)
      t=4: E(4..7) -> makespan 7!
    """
    specs = [("A", 1, 2), ("B", 2, 2), ("C", 3, 2), ("D", 4, 3), ("E", 5, 3)]
    blocks = [
        Block(
            block_id=bid,
            land_status=LandStatus.SCENARIO_APPROVED,
            required_redevelopment=True,
            existing_households=HousingCounts(standard=hh, accessible=0, livelihood=0),
            provenance_ref="SYNTHETIC_001",
            configurations=[
                BlockConfiguration(
                    configuration_id=f"{bid}1",
                    duration_periods=dur,
                    crew_requirement=1,
                    rehab_capacity=HousingCounts(standard=hh + 5, accessible=0, livelihood=0),
                    total_cost_inr=10_000_000,
                    sale_revenue_inr=0,
                    livelihood_penalty=0,
                    provenance_ref="SYNTHETIC_001",
                )
            ],
        )
        for bid, hh, dur in specs
    ]
    return Scenario(
        scenario_id="TEST_CREW_001",
        name="Fixture C - Crew bottleneck",
        dataset_kind="synthetic",
        horizon_periods=10,
        initial_capital_inr=500_000_000,
        max_parallel_crews=2,
        starter_housing=HousingCounts(standard=50, accessible=0, livelihood=0),
        blocks=blocks,
        provenance=[_synth_prov()],
    )


def fixture_d_housing_compatibility() -> Scenario:
    """Section 15.5 Fixture D: Category compatibility (accessible vs standard)."""
    return Scenario(
        scenario_id="TEST_COMPAT_001",
        name="Fixture D - Housing compatibility",
        dataset_kind="synthetic",
        horizon_periods=4,
        initial_capital_inr=100_000_000,
        max_parallel_crews=2,
        starter_housing=HousingCounts(standard=2, accessible=0, livelihood=0),
        blocks=[
            Block(
                block_id="A",
                land_status=LandStatus.SCENARIO_APPROVED,
                required_redevelopment=True,
                existing_households=HousingCounts(standard=0, accessible=1, livelihood=0),
                provenance_ref="SYNTHETIC_001",
                configurations=[
                    BlockConfiguration(
                        configuration_id="A1",
                        duration_periods=1,
                        crew_requirement=1,
                        rehab_capacity=HousingCounts(standard=2, accessible=2, livelihood=0),
                        total_cost_inr=20_000_000,
                        sale_revenue_inr=0,
                        livelihood_penalty=0,
                        provenance_ref="SYNTHETIC_001",
                    )
                ],
            ),
            Block(
                block_id="B",
                land_status=LandStatus.SCENARIO_APPROVED,
                required_redevelopment=True,
                existing_households=HousingCounts(standard=2, accessible=0, livelihood=0),
                provenance_ref="SYNTHETIC_001",
                configurations=[
                    BlockConfiguration(
                        configuration_id="B1",
                        duration_periods=1,
                        crew_requirement=1,
                        rehab_capacity=HousingCounts(standard=2, accessible=1, livelihood=0),
                        total_cost_inr=20_000_000,
                        sale_revenue_inr=0,
                        livelihood_penalty=0,
                        provenance_ref="SYNTHETIC_001",
                    )
                ],
            ),
        ],
        provenance=[_synth_prov()],
    )


def fixture_multiconfig_small() -> Scenario:
    """Small multi-configuration scenario for testing preset differentiation."""
    return Scenario(
        scenario_id="TEST_MULTICFG_001",
        name="Multi-configuration small trade-off fixture",
        dataset_kind="synthetic",
        horizon_periods=6,
        initial_capital_inr=120_000_000,
        max_parallel_crews=2,
        starter_housing=HousingCounts(standard=10, accessible=2, livelihood=2),
        blocks=[
            Block(
                block_id="B1",
                land_status=LandStatus.SCENARIO_APPROVED,
                required_redevelopment=True,
                existing_households=HousingCounts(standard=6, accessible=1, livelihood=1),
                provenance_ref="SYNTHETIC_001",
                configurations=[
                    BlockConfiguration(
                        configuration_id="CHEAP_SLOW",
                        duration_periods=3,
                        crew_requirement=1,
                        rehab_capacity=HousingCounts(standard=10, accessible=2, livelihood=2),
                        total_cost_inr=30_000_000,
                        sale_revenue_inr=20_000_000,
                        livelihood_penalty=10,
                        provenance_ref="SYNTHETIC_001",
                    ),
                    BlockConfiguration(
                        configuration_id="FAST_EXPENSIVE",
                        duration_periods=1,
                        crew_requirement=2,
                        rehab_capacity=HousingCounts(standard=10, accessible=2, livelihood=2),
                        total_cost_inr=70_000_000,
                        sale_revenue_inr=20_000_000,
                        livelihood_penalty=2,
                        provenance_ref="SYNTHETIC_001",
                    ),
                ],
            ),
            Block(
                block_id="B2",
                land_status=LandStatus.SCENARIO_APPROVED,
                required_redevelopment=True,
                existing_households=HousingCounts(standard=6, accessible=1, livelihood=1),
                provenance_ref="SYNTHETIC_001",
                configurations=[
                    BlockConfiguration(
                        configuration_id="LOW_PENALTY",
                        duration_periods=2,
                        crew_requirement=1,
                        rehab_capacity=HousingCounts(standard=10, accessible=2, livelihood=2),
                        total_cost_inr=45_000_000,
                        sale_revenue_inr=10_000_000,
                        livelihood_penalty=0,
                        provenance_ref="SYNTHETIC_001",
                    ),
                    BlockConfiguration(
                        configuration_id="LOW_COST",
                        duration_periods=2,
                        crew_requirement=1,
                        rehab_capacity=HousingCounts(standard=10, accessible=2, livelihood=2),
                        total_cost_inr=35_000_000,
                        sale_revenue_inr=10_000_000,
                        livelihood_penalty=12,
                        provenance_ref="SYNTHETIC_001",
                    ),
                ],
            ),
        ],
        provenance=[_synth_prov()],
    )
