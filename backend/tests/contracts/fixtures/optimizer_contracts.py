# =============================================================================
# VENDORED TEST FIXTURE — DO NOT EDIT.
# Byte-exact snapshot of Aradhya's frozen contract:
#   origin/feat/optimizer:backend/app/optimizer/contracts.py @ 70390cf
# (git blob f323e21b76162ee895c8bac43be5a90ec6d8119e)
# Purpose: schema-drift tests in backend/tests/contracts compare Shrikar's
# canonical app.schemas mirrors against THIS file's generated JSON Schema.
# Refresh by re-vendoring from the optimizer branch, never by hand-editing.
# =============================================================================
"""Canonical contract models and validation adapters for the optimizer module.

Uses `app.schemas` when Shrikar's schema package is present in the monorepo,
and falls back to exact Pydantic v2 definitions matching Section 10, 12, 16,
and 17 of the Master Engineering Specification V3.0.
"""

from __future__ import annotations

import math
from enum import Enum
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, PrivateAttr, field_validator, model_validator

HOUSING_CATEGORIES: tuple[str, ...] = ("standard", "accessible", "livelihood")
PRESET_WEIGHTS: dict[str, tuple[int, int, int]] = {
    "economic": (70, 20, 10),
    "accelerated": (20, 70, 10),
    "balanced": (40, 30, 30),
}

# Protective bounds from Section 10.1
MAX_REDEVELOPMENT_BLOCKS = 25
MAX_CONFIGS_PER_BLOCK = 3
MAX_HORIZON_PERIODS = 32
MAX_PUBLIC_SOLVE_SECONDS = 15.0


class LandStatus(str, Enum):
    SCENARIO_APPROVED = "scenario_approved"
    CANDIDATE = "candidate"
    RESTRICTED = "restricted"
    UNKNOWN = "unknown"


class SolverStatus(str, Enum):
    OPTIMAL = "OPTIMAL"
    FEASIBLE = "FEASIBLE"
    INFEASIBLE = "INFEASIBLE"
    UNKNOWN = "UNKNOWN"
    MODEL_INVALID = "MODEL_INVALID"
    ERROR = "ERROR"


PresetName = Literal["economic", "accelerated", "balanced"]


class HousingCounts(BaseModel):
    model_config = ConfigDict(extra="forbid")

    standard: int = Field(ge=0)
    accessible: int = Field(ge=0)
    livelihood: int = Field(ge=0)

    def as_dict(self) -> dict[str, int]:
        return {
            "standard": self.standard,
            "accessible": self.accessible,
            "livelihood": self.livelihood,
        }

    def total(self) -> int:
        return self.standard + self.accessible + self.livelihood


class FinancePolicy(BaseModel):
    model_config = ConfigDict(extra="forbid")

    construction_payment: Literal["upfront"] = "upfront"
    sale_revenue_lag_periods: int = Field(default=1, ge=0)


class ProvenanceRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1)
    category: Literal["observed", "estimated", "synthetic", "user_provided"]
    source_name: str = Field(min_length=1)
    source_url: str | None = None
    dataset_version: str | None = None
    acquisition_date: str | None = None
    retrieved_at: str | None = None
    license: str | None = None
    method: str = Field(min_length=1)
    limitations: list[str] = Field(default_factory=list)


class BlockConfiguration(BaseModel):
    model_config = ConfigDict(extra="forbid")

    configuration_id: str = Field(min_length=1)
    duration_periods: int = Field(gt=0)
    crew_requirement: int = Field(gt=0)
    rehab_capacity: HousingCounts
    total_cost_inr: int = Field(ge=0)
    sale_revenue_inr: int = Field(ge=0)
    livelihood_penalty: int = Field(default=0, ge=0)
    height_m: float | None = Field(default=None, gt=0)
    gross_floor_area_m2: float | None = Field(default=None, gt=0)
    provenance_ref: str = Field(min_length=1)

    @field_validator("height_m", "gross_floor_area_m2")
    @classmethod
    def _reject_non_finite(cls, v: float | None) -> float | None:
        if v is not None and not math.isfinite(v):
            raise ValueError("Numeric measurement must be finite")
        return v


class Block(BaseModel):
    model_config = ConfigDict(extra="forbid")

    block_id: str = Field(min_length=1)
    geometry_id: str | None = None
    land_status: LandStatus
    required_redevelopment: bool
    existing_households: HousingCounts
    provenance_ref: str = Field(min_length=1)
    configurations: list[BlockConfiguration] = Field(default_factory=list)

    @model_validator(mode="after")
    def _validate_block(self) -> "Block":
        cfg_ids = [c.configuration_id for c in self.configurations]
        if len(cfg_ids) != len(set(cfg_ids)):
            raise ValueError(f"Duplicate configuration_id in block {self.block_id}")
        if self.required_redevelopment:
            if self.land_status != LandStatus.SCENARIO_APPROVED:
                raise ValueError(
                    f"Required redevelopment block {self.block_id} must have land_status='scenario_approved'"
                )
            if not self.configurations:
                raise ValueError(
                    f"Required redevelopment block {self.block_id} must have at least one configuration"
                )
        return self


class Scenario(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schema_version: Literal["1.0"] = "1.0"
    scenario_id: str = Field(min_length=1)
    name: str = Field(min_length=1)
    dataset_kind: Literal["observed", "estimated", "synthetic", "mixed"] = "synthetic"
    currency: Literal["INR"] = "INR"
    period_months: int = Field(default=6, gt=0)
    horizon_periods: int = Field(gt=0)
    initial_capital_inr: int = Field(ge=0)
    max_parallel_crews: int = Field(gt=0)
    starter_housing: HousingCounts
    finance_policy: FinancePolicy = Field(default_factory=FinancePolicy)
    blocks: list[Block] = Field(min_length=1)
    provenance: list[ProvenanceRecord] = Field(min_length=1)

    @model_validator(mode="after")
    def _validate_scenario(self) -> "Scenario":
        block_ids = [b.block_id for b in self.blocks]
        if len(block_ids) != len(set(block_ids)):
            raise ValueError("Duplicate block_id in scenario")

        prov_ids = {p.id for p in self.provenance}
        if len(prov_ids) != len(self.provenance):
            raise ValueError("Duplicate provenance id in scenario")

        for b in self.blocks:
            if b.provenance_ref not in prov_ids:
                raise ValueError(
                    f"Block {b.block_id} references unknown provenance_ref '{b.provenance_ref}'"
                )
            for cfg in b.configurations:
                if cfg.provenance_ref not in prov_ids:
                    raise ValueError(
                        f"Configuration {b.block_id}/{cfg.configuration_id} references unknown provenance_ref '{cfg.provenance_ref}'"
                    )
        return self


class ScheduleItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    block_id: str = Field(min_length=1)
    configuration_id: str = Field(min_length=1)
    start_period: int = Field(ge=0)
    completion_period: int = Field(gt=0)


class DiagnosticsResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["OPTIMAL", "FEASIBLE", "INFEASIBLE", "UNKNOWN", "NOT_NEEDED", "ERROR"]
    summary: str
    additional_starter_housing: HousingCounts | None = None
    starter_housing_status: Literal["minimum", "sufficient", "infeasible", "unknown", "not_applicable"] = "not_applicable"
    additional_initial_capital_inr: int | None = Field(default=None, ge=0)
    capital_status: Literal["minimum", "sufficient", "infeasible", "unknown", "not_applicable"] = "not_applicable"
    explanations: list[str] = Field(default_factory=list)
    checks: list[dict[str, Any]] = Field(default_factory=list)
    solver_runtime_ms: float | None = None


class ScheduleResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schema_version: Literal["1.0"] = "1.0"
    scenario_id: str = Field(min_length=1)
    status: SolverStatus
    preset: PresetName = "balanced"
    solver_runtime_ms: float | None = None
    objective_value: float | None = None
    best_objective_bound: float | None = None
    schedule: list[ScheduleItem] = Field(default_factory=list)
    diagnostics: DiagnosticsResult | dict[str, Any] | None = None

    # Non-serialized solver telemetry accessible to benchmarks/verifier wrappers
    # without altering the frozen JSON contract (Section 12.1).
    _solver_metadata: dict[str, Any] = PrivateAttr(default_factory=dict)

    @property
    def solver_metadata(self) -> dict[str, Any]:
        return self._solver_metadata

    def set_solver_metadata(self, **kwargs: Any) -> None:
        self._solver_metadata.update(kwargs)


class CostIncreaseDisruption(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["construction_cost_increase"] = "construction_cost_increase"
    effective_period: int = Field(ge=0)
    increase_basis_points: int = Field(ge=0)


class ReplanRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schema_version: Literal["1.0"] = "1.0"
    plan_id: str = Field(min_length=1)
    disruption: CostIncreaseDisruption
    preset: PresetName = "balanced"


def coerce_scenario(scenario: Scenario | dict[str, Any] | Any) -> Scenario:
    """Validate or adapt an incoming scenario object (including external Pydantic models)."""
    if isinstance(scenario, Scenario):
        return scenario
    if hasattr(scenario, "model_dump"):
        return Scenario.model_validate(scenario.model_dump())
    return Scenario.model_validate(scenario)


def coerce_schedule_result(result: ScheduleResult | dict[str, Any] | Any) -> ScheduleResult:
    """Validate or adapt an incoming schedule result object."""
    if isinstance(result, ScheduleResult):
        return result
    if hasattr(result, "model_dump"):
        adapted = ScheduleResult.model_validate(result.model_dump())
        if hasattr(result, "solver_metadata") and isinstance(result.solver_metadata, dict):
            adapted.set_solver_metadata(**result.solver_metadata)
        return adapted
    return ScheduleResult.model_validate(result)


def coerce_replan_request(request: ReplanRequest | dict[str, Any] | Any) -> ReplanRequest:
    """Validate or adapt an incoming replan request."""
    if isinstance(request, ReplanRequest):
        return request
    if hasattr(request, "model_dump"):
        return ReplanRequest.model_validate(request.model_dump())
    return ReplanRequest.model_validate(request)
