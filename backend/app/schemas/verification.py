"""VerificationReport schema (Shrikar-owned).

Grounded in ``contracts/mathematical_model.md``: the independent verifier
replays the raw ``ScheduleResult`` against the scenario using the §5
event-ordering steps and §4 mandatory constraints, then emits this report.
The frontend gates plan rendering on it (Mayur's ``frontend/src/App.tsx``).

The report carries the verifier's own reconstructions — ``period_states``
(replayed trajectory) and ``financial_summary`` (recomputed §4.4 economics) —
plus ``solver_claimed_status`` so the optimizer's claim is recorded without
ever being trusted: the verdict derives exclusively from ``checks``.
"""

from __future__ import annotations

from typing import Literal

from pydantic import Field, model_validator

from .base import BaseContractModel
from .enums import SolverStatus, VerificationVerdict
from .finance import PeriodState


class VerificationCheck(BaseContractModel):
    """One replayed constraint/ordering check.

    ``constraint_ref`` cites the mathematical contract section being checked
    ("4.1", "4.2", "4.3", "4.4" or "5"). ``severity`` is "error" for every
    failed constraint, "info" for advisory items. ``applicability`` is
    "not_applicable" when the constraint is not defined in the frozen model
    (the check passes vacuously and its explanation cites the missing team
    decision — no constraint is ever invented). ``expected``/``actual`` carry
    human-readable values used in the failure explanation.
    """

    check_id: str = Field(min_length=1)
    constraint_ref: str = Field(min_length=1)
    passed: bool
    message: str | None = None
    severity: Literal["error", "warning", "info"] = "error"
    applicability: Literal["applied", "not_applicable"] = "applied"
    block_ids: list[str] = Field(default_factory=list)
    periods: list[int] = Field(default_factory=list)
    expected: str | None = None
    actual: str | None = None
    explanation: str | None = None


class FinancialVerificationSummary(BaseContractModel):
    """Financial section of the verification report (§4.4).

    Recomputed by the verifier's own event replay; the optimizer's economics
    summary is never trusted. Cash balances MAY be negative so infeasible
    trajectories are representable; ``cash_nonnegative_all_periods`` is the
    §4.4 verdict (K_t >= 0 for every recorded period).
    """

    initial_capital_inr: int = Field(ge=0)
    total_cost_inr: int = Field(ge=0)
    total_projected_revenue_inr: int = Field(ge=0)
    realized_revenue_within_horizon_inr: int = Field(ge=0)
    pending_revenue_after_horizon_inr: int = Field(ge=0)
    final_cash_balance_inr: int
    min_cash_balance_inr: int
    cash_nonnegative_all_periods: bool


class VerificationReport(BaseContractModel):
    schema_version: Literal["1.0"] = "1.0"
    plan_id: str = Field(min_length=1)
    scenario_id: str = Field(min_length=1)
    verdict: VerificationVerdict
    checks: list[VerificationCheck] = Field(min_length=1)
    discrepancies: list[str] = Field(default_factory=list)
    solver_claimed_status: SolverStatus | None = None
    period_states: list[PeriodState] = Field(default_factory=list)
    financial_summary: FinancialVerificationSummary | None = None

    @property
    def verified(self) -> bool:
        return self.verdict is VerificationVerdict.ACCEPTED

    @model_validator(mode="after")
    def _verdict_matches_checks(self) -> "VerificationReport":
        check_ids = [c.check_id for c in self.checks]
        if len(check_ids) != len(set(check_ids)):
            raise ValueError("Duplicate check_id in verification report")

        failed = [c for c in self.checks if not c.passed]
        if self.verdict is VerificationVerdict.ACCEPTED and failed:
            raise ValueError(
                f"verdict=ACCEPTED but {len(failed)} check(s) failed: "
                + ", ".join(c.check_id for c in failed)
            )
        if self.verdict is VerificationVerdict.REJECTED and not failed:
            raise ValueError("verdict=REJECTED but every check passed")
        return self
