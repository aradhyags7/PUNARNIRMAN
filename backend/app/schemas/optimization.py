"""Optimization request DTOs (Shrikar-owned API inputs).

``OptimizationRequest`` + ``ScenarioOverrides`` are the exact body the
frontend submits to ``POST /api/v1/optimize`` (Mayur's ``frontend/src/App.tsx``):
``{scenario_id, preset, overrides: {...}}``. The planning service merges
allowed overrides into an immutable per-job snapshot.

``CostIncreaseDisruption`` and ``ReplanRequest`` are exact mirrors of
Aradhya's ``app/optimizer/contracts.py`` (schema 1.0) and match the frontend's
replan payload field-for-field.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import Field

from .base import BaseContractModel
from .enums import PresetName
from .scenario import HousingCounts, MAX_HORIZON_PERIODS


class ScenarioOverrides(BaseContractModel):
    """User override values for ``POST /optimize`` (frontend App.tsx controls).

    Only the protective bound MAX_HORIZON_PERIODS from the optimizer contract
    (Section 10.1) is applied here. Omitted fields keep their scenario values.
    """

    initial_capital_inr: int | None = Field(default=None, ge=0)
    max_parallel_crews: int | None = Field(default=None, gt=0)
    starter_housing: HousingCounts | None = None
    horizon_periods: int | None = Field(default=None, gt=0, le=MAX_HORIZON_PERIODS)


class OptimizationRequest(BaseContractModel):
    scenario_id: str = Field(min_length=1)
    preset: PresetName = "balanced"
    overrides: ScenarioOverrides | None = None


class CostIncreaseDisruption(BaseContractModel):
    type: Literal["construction_cost_increase"] = "construction_cost_increase"
    effective_period: int = Field(ge=0)
    increase_basis_points: int = Field(ge=0)


class ReplanRequest(BaseContractModel):
    schema_version: Literal["1.0"] = "1.0"
    plan_id: str = Field(min_length=1)
    disruption: CostIncreaseDisruption
    preset: PresetName = "balanced"


def coerce_replan_request(
    request: ReplanRequest | dict[str, Any] | Any,
) -> ReplanRequest:
    """Validate or adapt an incoming replan request."""
    if isinstance(request, ReplanRequest):
        return request
    if hasattr(request, "model_dump"):
        return ReplanRequest.model_validate(request.model_dump())
    return ReplanRequest.model_validate(request)
