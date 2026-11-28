"""Schedule schemas: the frozen raw ScheduleResult contract + replay events.

``ScheduleItem``, ``DiagnosticsResult`` and ``ScheduleResult`` are exact
mirrors of Aradhya's ``app/optimizer/contracts.py`` (schema 1.0, frozen) —
no added constraints, no class docstrings, so generated JSON Schema stays
equivalent. ``ScheduleEvent`` is Shrikar-owned, grounded in the nine event
steps of ``contracts/mathematical_model.md`` §5, and feeds the independent
event-replay verifier.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import Field, PrivateAttr

from .base import BaseContractModel
from .enums import PresetName, ScheduleEventType, SolverStatus
from .scenario import HousingCounts


class ScheduleItem(BaseContractModel):
    block_id: str = Field(min_length=1)
    configuration_id: str = Field(min_length=1)
    start_period: int = Field(ge=0)
    completion_period: int = Field(gt=0)


class DiagnosticsResult(BaseContractModel):
    status: Literal[
        "OPTIMAL", "FEASIBLE", "INFEASIBLE", "UNKNOWN", "NOT_NEEDED", "ERROR"
    ]
    summary: str
    additional_starter_housing: HousingCounts | None = None
    starter_housing_status: Literal[
        "minimum", "sufficient", "infeasible", "unknown", "not_applicable"
    ] = "not_applicable"
    additional_initial_capital_inr: int | None = Field(default=None, ge=0)
    capital_status: Literal[
        "minimum", "sufficient", "infeasible", "unknown", "not_applicable"
    ] = "not_applicable"
    explanations: list[str] = Field(default_factory=list)
    checks: list[dict[str, Any]] = Field(default_factory=list)
    solver_runtime_ms: float | None = None


class ScheduleResult(BaseContractModel):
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
    # without altering the frozen JSON contract.
    _solver_metadata: dict[str, Any] = PrivateAttr(default_factory=dict)

    @property
    def solver_metadata(self) -> dict[str, Any]:
        return self._solver_metadata

    def set_solver_metadata(self, **kwargs: Any) -> None:
        self._solver_metadata.update(kwargs)


def coerce_schedule_result(
    result: ScheduleResult | dict[str, Any] | Any,
) -> ScheduleResult:
    """Validate or adapt an incoming schedule result object."""
    if isinstance(result, ScheduleResult):
        return result
    if hasattr(result, "model_dump"):
        adapted = ScheduleResult.model_validate(result.model_dump())
        if hasattr(result, "solver_metadata") and isinstance(result.solver_metadata, dict):
            adapted.set_solver_metadata(**result.solver_metadata)
        return adapted
    return ScheduleResult.model_validate(result)


class ScheduleEvent(BaseContractModel):
    """One step of the period replay, per mathematical_model.md §5 ordering.

    ``order_index`` follows the step numbering of §5 (1 = construction
    completion, ... 9 = record end-of-period state). Monetary events
    (sale revenue credit, expenditure deduction) carry ``amount_inr``; housing
    events (capacity credit, allocation) carry ``housing``; crew events
    (release, reservation) carry ``crew_count``.
    """

    period: int = Field(ge=0)
    order_index: int = Field(ge=0)
    event_type: ScheduleEventType
    block_id: str | None = Field(default=None, min_length=1)
    configuration_id: str | None = Field(default=None, min_length=1)
    amount_inr: int | None = Field(default=None, ge=0)
    housing: HousingCounts | None = None
    crew_count: int | None = Field(default=None, ge=0)
