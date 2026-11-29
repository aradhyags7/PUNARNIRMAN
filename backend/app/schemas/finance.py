"""PlanResult schema (Shrikar-owned): the canonical, immutable plan document.

This is the response model for ``GET /api/v1/plans/{id}``. The frontend
explicitly gates detailed rendering on it (Mayur's ``frontend/src/App.tsx``).

Grounding (no invented fields):
- Identity/linkage mirrors the Job contract the frontend already polls.
- ``schedule`` is the raw ``ScheduleResult.schedule`` (frozen optimizer
  contract, schema 1.0).
- ``metrics`` uses the exact field names of the optimizer's benchmark
  economics summary (``summarize_schedule_economics`` +
  ``benchmarks/results/results.json``).
- ``period_states`` records the end-of-period state per
  mathematical_model.md §5 step 9, with the §4.4 invariant
  (``cash_balance_inr >= 0`` in every period).

Finance computation logic itself is out of scope here (finance/ phase); this
module only defines the wire contract the computation must produce.
"""

from __future__ import annotations

from typing import Literal

from pydantic import Field, model_validator

from .base import BaseContractModel
from .enums import DatasetKind, PresetName, SolverStatus, VerificationVerdict
from .scenario import HousingCounts
from .schedule import ScheduleItem


class PeriodState(BaseContractModel):
    """End-of-period state recorded at §5 step 9 of the mathematical model.

    All monetary values are integer INR. ``cash_balance_inr`` is the closing
    balance and MAY be negative: §4.4 requires non-negative cash for feasible
    plans, but the finance engine must also represent infeasible trajectories
    so deficits can be measured. Optional fields (opening/inflow, recognized/
    pending revenue, penalties, completions) default to zero/empty for
    backward compatibility and are populated by ``app.finance``;
    ``displaced_households``/``housing_capacity`` (cumulative end-of-period
    values) are populated by the independent verification replay
    (``app.verification``), which owns the housing cascade of §4.2.
    """

    period: int = Field(ge=0)
    vacant_housing: HousingCounts
    available_crews: int = Field(ge=0)
    opening_cash_balance_inr: int = 0
    capital_inflow_inr: int = Field(default=0, ge=0)
    cash_balance_inr: int
    construction_expenditure_inr: int = Field(ge=0)
    sale_revenue_inr: int = Field(ge=0)
    revenue_recognized_inr: int = Field(default=0, ge=0)
    pending_revenue_inr: int = Field(default=0, ge=0)
    livelihood_penalty_inr: int = Field(default=0, ge=0)
    blocks_completed: list[str] = Field(default_factory=list)
    # Populated by app.verification's replay (optional for finance-only use):
    displaced_households: HousingCounts | None = None
    housing_capacity: HousingCounts | None = None


class PlanMetrics(BaseContractModel):
    """Financial/timeline totals; field names match the optimizer's economics
    summary exactly (``app/optimizer/extraction.py`` +
    ``benchmarks/results/results.json``)."""

    total_cost_inr: int = Field(ge=0)
    makespan_periods: int = Field(ge=0)
    total_livelihood_penalty: int = Field(ge=0)
    realized_revenue_within_horizon_inr: int = Field(ge=0)
    pending_revenue_after_horizon_inr: int = Field(ge=0)
    # Allow negative: infeasible schedules can end the horizon with negative
    # balances (financial feasibility is reported separately, never assumed).
    final_cash_balance_inr: int
    min_cash_balance_inr: int
    total_modelled_households: int | None = Field(default=None, ge=0)
    households_accounted_for: int | None = Field(default=None, ge=0)


class PlanBlockDetails(BaseContractModel):
    geometry_id: str | None = None
    existing_households: HousingCounts
    rehab_capacity: HousingCounts
    construction_expenditure_inr: int = Field(ge=0)
    crew_requirement: int = Field(gt=0)
    provenance_ref: str
    height_m: float | None = Field(default=None, gt=0)
    gross_floor_area_m2: float | None = Field(default=None, gt=0)


class PlanResult(BaseContractModel):
    schema_version: Literal["1.0"] = "1.0"
    plan_id: str = Field(min_length=1)
    scenario_id: str = Field(min_length=1)
    job_id: str = Field(min_length=1)
    parent_plan_id: str | None = Field(default=None, min_length=1)
    preset: PresetName = "balanced"
    solver_status: SolverStatus
    created_at: str | None = Field(default=None, min_length=1)
    dataset_kind: DatasetKind | None = None
    horizon_periods: int | None = Field(default=None, gt=0)
    period_months: int | None = Field(default=None, gt=0)
    max_parallel_crews: int | None = Field(default=None, gt=0)
    scenario_hash: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    solver_runtime_ms: float | None = Field(default=None, ge=0)
    objective_value: float | None = None
    best_objective_bound: float | None = None
    objective_gap: float | None = Field(default=None, ge=0)
    verification_status: VerificationVerdict | None = None
    schedule: list[ScheduleItem] = Field(default_factory=list)
    metrics: PlanMetrics
    period_states: list[PeriodState] = Field(default_factory=list)
    block_details: dict[str, PlanBlockDetails] = Field(default_factory=dict)

    @model_validator(mode="after")
    def _validate_plan(self) -> "PlanResult":
        # The frontend only requests a plan when solver_status is terminal and
        # plan-producing (OPTIMAL/FEASIBLE); everything else yields no plan_id.
        if self.solver_status not in (SolverStatus.OPTIMAL, SolverStatus.FEASIBLE):
            raise ValueError(
                f"solver_status={self.solver_status.value} cannot produce a plan; "
                "expected OPTIMAL or FEASIBLE"
            )

        block_ids = [item.block_id for item in self.schedule]
        if len(block_ids) != len(set(block_ids)):
            raise ValueError("Duplicate block_id in plan schedule")

        if self.period_states:
            horizon = len(self.period_states)
            if self.metrics.makespan_periods > horizon:
                raise ValueError(
                    f"makespan_periods={self.metrics.makespan_periods} exceeds "
                    f"{horizon} recorded period states"
                )
            for item in self.schedule:
                if item.start_period >= horizon:
                    raise ValueError(
                        f"Schedule item {item.block_id} starts at period "
                        f"{item.start_period}, outside recorded periods (0..{horizon - 1})"
                    )
                if item.completion_period > horizon:
                    raise ValueError(
                        f"Schedule item {item.block_id} completes at period "
                        f"{item.completion_period}, outside recorded periods (1..{horizon})"
                    )
        return self
