"""Canonical Scenario schema (Shrikar-owned mirror of the frozen optimizer contract).

Field-for-field and validation-for-validation mirror of Aradhya's
``app/optimizer/contracts.py`` (snapshot: origin/feat/optimizer @ 70390cf,
schema 1.0). The mirrored classes intentionally carry NO docstrings and NO
additional constraints so their generated JSON Schema remains byte-equivalent
to the optimizer's; contract tests in ``backend/tests/contracts`` enforce this.

Protective bounds (MAX_REDEVELOPMENT_BLOCKS, MAX_CONFIGS_PER_BLOCK,
MAX_HORIZON_PERIODS, MAX_PUBLIC_SOLVE_SECONDS) are enforced by the optimizer's
``solve()`` at call time — NOT by schema validation — exactly like the frozen
contract. Do not add them as model constraints.
"""

from __future__ import annotations

import math
from typing import Any, Literal

from pydantic import Field, field_validator, model_validator

from .base import BaseContractModel
from .enums import DatasetKind, LandStatus

HOUSING_CATEGORIES: tuple[str, ...] = ("standard", "accessible", "livelihood")

# Protective bounds from the optimizer contract (Section 10.1). Mirrored values
# only; enforcement stays inside Aradhya's solve().
MAX_REDEVELOPMENT_BLOCKS = 25
MAX_CONFIGS_PER_BLOCK = 3
MAX_HORIZON_PERIODS = 32
MAX_PUBLIC_SOLVE_SECONDS = 15.0


class HousingCounts(BaseContractModel):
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


class FinancePolicy(BaseContractModel):
    construction_payment: Literal["upfront"] = "upfront"
    sale_revenue_lag_periods: int = Field(default=1, ge=0)


class ProvenanceRecord(BaseContractModel):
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


class BlockConfiguration(BaseContractModel):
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


class Block(BaseContractModel):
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


class Scenario(BaseContractModel):
    schema_version: Literal["1.0"] = "1.0"
    scenario_id: str = Field(min_length=1)
    name: str = Field(min_length=1)
    dataset_kind: DatasetKind = "synthetic"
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


def coerce_scenario(scenario: Scenario | dict[str, Any] | Any) -> Scenario:
    """Validate or adapt an incoming scenario object (including external Pydantic models)."""
    if isinstance(scenario, Scenario):
        return scenario
    if hasattr(scenario, "model_dump"):
        return Scenario.model_validate(scenario.model_dump())
    return Scenario.model_validate(scenario)
