"""Versioned contracts for aggregate transit-and-return redevelopment."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

Category = Literal["standard", "accessible", "livelihood"]
CATEGORIES = ("standard", "accessible", "livelihood")
Strategy = Literal["lowest_cost", "fastest", "balanced", "resident_first"]
Status = Literal["OPTIMAL", "FEASIBLE", "INFEASIBLE", "UNKNOWN", "MODEL_INVALID", "ERROR"]


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Units(Contract):
    standard: int = Field(0, ge=0, le=36000)
    accessible: int = Field(0, ge=0, le=36000)
    livelihood: int = Field(0, ge=0, le=36000)

    def total(self) -> int:
        return self.standard + self.accessible + self.livelihood

    def covers(self, required: Units) -> bool:
        return all(getattr(self, q) >= getattr(required, q) for q in CATEGORIES)


class Configuration(Contract):
    id: str
    capacity: Units
    duration: int = Field(ge=1, le=16)
    readiness: int = Field(default=0, ge=0, le=4)
    crews: int = Field(ge=1, le=12)
    construction_inr: int = Field(ge=0, le=10**11)
    demolition_inr: int = Field(default=0, ge=0, le=10**11)
    infrastructure_inr: int = Field(default=0, ge=0, le=10**11)
    overhead_inr: int = Field(default=0, ge=0, le=10**11)
    land_inr: int = Field(default=0, ge=0, le=10**11)
    sale_revenue_inr: int = Field(default=0, ge=0, le=10**11)
    revenue_lag: int = Field(default=1, ge=1, le=16)
    geometry_validated: bool
    height_m: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    gross_floor_area_m2: float | None = Field(default=None, gt=0, allow_inf_nan=False)

    def cost(self, multiplier_bps: int = 0) -> int:
        changed = (self.construction_inr * (10_000 + multiplier_bps) + 9_999) // 10_000
        return changed + self.demolition_inr + self.infrastructure_inr + self.overhead_inr + self.land_inr


class Block(Contract):
    id: str
    households: Units
    eligible: bool
    configurations: list[Configuration] = Field(max_length=3)


class Site(Contract):
    id: str
    eligible: bool
    configurations: list[Configuration] = Field(max_length=3)
    distance_m: dict[str, int] = Field(default_factory=dict)
    operating_inr_per_period: int = Field(default=0, ge=0, le=10**10)
    disposition: Literal["retain", "repurpose", "decommission"] = "retain"
    disposition_inr: int = Field(default=0, ge=0, le=10**10)


class Scenario(Contract):
    version: Literal["2.0"] = "2.0"
    capital_inr: int = Field(ge=0, le=10**13)
    crews: int = Field(ge=1, le=12)
    horizon: int = Field(ge=2, le=32)
    period_months: int = Field(default=6, ge=1, le=12)
    move_in_periods: int = Field(default=0, ge=0, le=3)
    return_periods: int = Field(default=0, ge=0, le=3)
    relocation_inr_per_household: int = Field(default=0, ge=0, le=10**7)
    blocks: list[Block] = Field(min_length=1, max_length=12)
    sites: list[Site] = Field(max_length=4)

    @model_validator(mode="after")
    def stable_ids(self) -> Scenario:
        if any(max(block.households.model_dump().values()) > 3000 for block in self.blocks):
            raise ValueError("Each block can model at most 3,000 households per compatibility category.")
        for collection in (self.blocks, self.sites):
            if len({entry.id for entry in collection}) != len(collection):
                raise ValueError("Block and site identifiers must be unique within their collection.")
            for entry in collection:
                if len({item.id for item in entry.configurations}) != len(entry.configurations):
                    raise ValueError("Configuration identifiers must be unique within their site or block.")
        return self

    def baseline(self) -> tuple[int, Units]:
        return (
            max(block.households.total() for block in self.blocks),
            Units(**{q: max(getattr(block.households, q) for block in self.blocks) for q in CATEGORIES}),
        )


class Start(Contract):
    id: str
    configuration: str
    start: int = Field(ge=0)
    finish: int = Field(ge=0)
    move_in: int = Field(ge=0)
    returned: int = Field(ge=0)


class FacilityStart(Contract):
    id: str
    configuration: str
    start: int = Field(ge=0)
    finish: int = Field(ge=0)
    operational: int = Field(ge=0)


class Schedule(Contract):
    facility: FacilityStart
    blocks: list[Start]


class Shock(Contract):
    effective_period: int = Field(ge=0, le=31)
    increase_bps: int = Field(default=2500, ge=1, le=20_000)


class Movement(Contract):
    block_id: str
    site_id: str
    households: Units
    distance_m: int | None = None


class Ledger(Contract):
    transit_construction: int = 0
    redevelopment_construction: int = 0
    demolition: int = 0
    infrastructure: int = 0
    overhead: int = 0
    land: int = 0
    relocation: int = 0
    transit_operation: int = 0
    disposition: int = 0

    def sum(self) -> int:
        return sum(self.model_dump().values())


class PeriodState(Contract):
    period: int
    original_households: Units
    transit_households: Units
    permanent_households: Units
    transit_capacity: Units
    transit_occupants: dict[str, Units]
    active_blocks: list[str]
    completed_blocks: list[str]
    relocations: list[Movement]
    returns: list[Movement]
    facility_state: Literal["scheduled", "construction", "readiness", "operational", "retain", "repurpose", "decommission"]
    active_crews: int
    opening_cash_inr: int
    cash_inr: int
    revenue_inr: int
    expenditure: Ledger


class Verification(Contract):
    accepted: bool
    failures: list[str]
    checks: dict[str, Literal["passed", "failed", "not_assessed"]]
    periods: list[PeriodState]
    total_expenditure_inr: int = 0
    minimum_cash_inr: int = 0
    realized_revenue_inr: int = 0
    pending_revenue_inr: int = 0
    peak_transit: int = 0
    household_months: int = 0
    completion_period: int = 0
    crew_utilization_percent: float = 0
    weighted_relocation_metres: int | None = None


class Outcome(Contract):
    status: Status
    schedule: Schedule | None = None
    objective: float | None = None
    bound: float | None = None
    solve_ms: float
    diagnostics: list[str] = Field(default_factory=list)
