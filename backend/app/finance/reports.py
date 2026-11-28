"""Financial explainability (Step 6 of the finance pipeline).

Produces a machine-readable breakdown in which every number is traceable to
its source schedule events and financial assumptions: the payload carries
the conventions snapshot (currency, payment profile, lag, horizon) alongside
per-period line items and reconciliation totals, so the frontend can render
cash-flow visualizations without recomputing anything.

Finance-owned model — not yet a wire contract; exposing it via the API
requires contract approval.
"""

from __future__ import annotations

from typing import Literal

from app.schemas import PeriodState, ScheduleItem, Scenario
from app.schemas.base import BaseContractModel

from .conventions import CURRENCY, CONSTRUCTION_PAYMENT_PROFILE
from .construction import compute_construction_ledger
from .metrics import calculate_metrics


class PeriodFinancialRecord(BaseContractModel):
    """Per-period cash-flow line item (reconcilable with PeriodState)."""

    period: int
    opening_cash_balance_inr: int
    capital_inflow_inr: int
    construction_expenditure_inr: int
    cumulative_expenditure_inr: int
    remaining_construction_commitment_inr: int
    revenue_recognized_inr: int
    revenue_received_inr: int
    cumulative_revenue_received_inr: int
    pending_revenue_inr: int
    livelihood_penalty_inr: int
    closing_cash_balance_inr: int
    blocks_completed: list[str]


class FinancialTotals(BaseContractModel):
    """Plan-level financial totals derived from the period trajectory."""

    total_construction_cost_inr: int
    total_projected_revenue_inr: int
    total_revenue_received_inr: int
    total_revenue_pending_inr: int
    total_livelihood_penalty: int
    peak_capital_requirement_inr: int
    min_cash_balance_inr: int
    cash_deficit_inr: int
    final_cash_balance_inr: int
    financially_feasible: bool


class FinancialBreakdown(BaseContractModel):
    """Machine-readable financial breakdown for frontend visualization."""

    scenario_id: str
    currency: Literal["INR"] = CURRENCY
    period_months: int
    horizon_periods: int
    initial_capital_inr: int
    construction_payment_profile: Literal["upfront"] = CONSTRUCTION_PAYMENT_PROFILE
    sale_revenue_lag_periods: int
    periods: list[PeriodFinancialRecord]
    totals: FinancialTotals


def build_financial_breakdown(
    scenario: Scenario,
    schedule: list[ScheduleItem],
    period_states: list[PeriodState],
) -> FinancialBreakdown:
    """Assemble the traceable financial breakdown from engine outputs."""
    horizon = scenario.horizon_periods
    construction = compute_construction_ledger(scenario, schedule)
    metrics = calculate_metrics(scenario, period_states)

    records: list[PeriodFinancialRecord] = []
    for state in period_states:
        t = state.period
        records.append(
            PeriodFinancialRecord(
                period=t,
                opening_cash_balance_inr=state.opening_cash_balance_inr,
                capital_inflow_inr=state.capital_inflow_inr,
                construction_expenditure_inr=state.construction_expenditure_inr,
                cumulative_expenditure_inr=construction.cumulative_expenditure_inr[t],
                remaining_construction_commitment_inr=construction.remaining_commitment_inr[t],
                revenue_recognized_inr=state.revenue_recognized_inr,
                revenue_received_inr=state.sale_revenue_inr,
                cumulative_revenue_received_inr=_cumulative_received(period_states, t),
                pending_revenue_inr=state.pending_revenue_inr,
                livelihood_penalty_inr=state.livelihood_penalty_inr,
                closing_cash_balance_inr=state.cash_balance_inr,
                blocks_completed=list(state.blocks_completed),
            )
        )

    initial_capital = scenario.initial_capital_inr
    min_cash = metrics.min_cash_balance_inr
    # Derived definitions (conventions.py): peak = K_0 - min K_t;
    # deficit = -min(0, min K_t) = max(0, peak - K_0).
    peak_capital_requirement = initial_capital - min_cash
    cash_deficit = max(0, peak_capital_requirement - initial_capital)

    totals = FinancialTotals(
        total_construction_cost_inr=metrics.total_cost_inr,
        total_projected_revenue_inr=(
            metrics.realized_revenue_within_horizon_inr
            + metrics.pending_revenue_after_horizon_inr
        ),
        total_revenue_received_inr=metrics.realized_revenue_within_horizon_inr,
        total_revenue_pending_inr=metrics.pending_revenue_after_horizon_inr,
        total_livelihood_penalty=metrics.total_livelihood_penalty,
        peak_capital_requirement_inr=peak_capital_requirement,
        min_cash_balance_inr=min_cash,
        cash_deficit_inr=cash_deficit,
        final_cash_balance_inr=metrics.final_cash_balance_inr,
        financially_feasible=min_cash >= 0,
    )

    return FinancialBreakdown(
        scenario_id=scenario.scenario_id,
        period_months=scenario.period_months,
        horizon_periods=horizon,
        initial_capital_inr=initial_capital,
        sale_revenue_lag_periods=scenario.finance_policy.sale_revenue_lag_periods,
        periods=records,
        totals=totals,
    )


def _cumulative_received(period_states: list[PeriodState], t: int) -> int:
    return sum(state.sale_revenue_inr for state in period_states[: t + 1])
