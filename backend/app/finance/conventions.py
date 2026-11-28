"""Authoritative financial conventions for the PUNARNIRMAN finance engine.

Every convention below cites its source. CONFIRMED items come from the frozen
contracts and mathematical model; DERIVED items are finance-owned definitions
built strictly from confirmed quantities and are pending team confirmation;
MISSING items are decisions the team must make before the corresponding
feature can be implemented. The engine never silently invents a missing
convention — it raises ``FinanceConventionError`` or refuses the feature.

Sources:
- ``contracts/mathematical_model.md`` §4.4 (financial feasibility), §5
  (event ordering within a period).
- ``backend/app/optimizer/contracts.py`` — frozen ``Scenario``,
  ``FinancePolicy``, ``ScheduleItem`` (schema 1.0).
- ``backend/app/optimizer/extraction.py`` — ``summarize_schedule_economics``,
  the reference implementation whose field names ``PlanMetrics`` mirrors.
"""

from __future__ import annotations

from typing import Literal

# ---------------------------------------------------------------------------
# CONFIRMED conventions (frozen contracts / mathematical model)
# ---------------------------------------------------------------------------

CONFIRMED = "confirmed (frozen contracts / mathematical model)"
"""Provenance label: convention stated verbatim in a frozen source."""

CURRENCY: Literal["INR"] = "INR"
"""Scenario.currency is a frozen Literal["INR"]; every monetary field is
suffixed ``_inr``. No currency conversion exists anywhere in the model."""

PERIOD_INDEXING = "zero-based integers 0..horizon_periods-1"
"""ScheduleItem.start_period >= 0; ScheduleItem.completion_period >= 1.
``horizon_periods`` (Scenario) is the number of recorded periods T; the last
recorded period index is T-1."""

PERIOD_DURATION_MONTHS = "scenario.period_months (default 6)"
"""Each period spans ``period_months`` calendar months. Finance math is
period-based; months are informational only."""

CONSTRUCTION_PAYMENT_PROFILE: Literal["upfront"] = "upfront"
"""FinancePolicy.construction_payment == "upfront": the full
``total_cost_inr`` of the chosen configuration is expended at the block's
``start_period`` (mathematical_model.md §5 step 7: 'Deduct upfront
expenditure simultaneously for all starts at t')."""

REVENUE_RECOGNITION_PERIOD = "completion_period = start_period + duration_periods"
"""Revenue is recognized when construction completes (ScheduleItem
completion_period; cf. mathematical_model.md §4.4 Rev_t definition)."""

REVENUE_RECEIPT_PERIOD = "completion_period + finance_policy.sale_revenue_lag_periods"
"""Revenue becomes available cash ``lag`` periods after completion
(FinancePolicy.sale_revenue_lag_periods, default 1; §4.4: revenue arriving at
tau + d + lag = t is credited at t). Lag = 0 means receipt at completion."""

REVENUE_CREDITED_BEFORE_EXPENDITURE = True
"""Within a period, receipts are credited before expenditure is deducted
(§5: step 4 'Credit sale revenue due at t' precedes step 7 'Deduct upfront
expenditure'; matches the reference implementation's period loop order)."""

INITIAL_CAPITAL_TIMING = "scenario.initial_capital_inr is available at period 0"
"""§4.4: K_0 is the initial capital at t = 0. The capital inflow lands in
period 0 before any period-0 events; later periods have zero inflow."""

CASH_BALANCE_INTERPRETATION = (
    "closing K_t = K_0 + Rev_t - Exp_t (cumulative); feasibility requires K_t >= 0 "
    "for every period (§4.4). The engine still represents negative K_t so "
    "infeasible schedules can be measured."
)
"""§4.4: K_t = K_0 + Rev_t - Exp_t >= 0. Feasibility is a REPORTED metric, never
silently assumed: the engine computes the actual trajectory and reports
``financially_feasible`` from it."""

REALIZED_VS_PENDING = "realized: receipt_period < horizon; pending: receipt_period >= horizon"
"""Matches the reference implementation exactly: revenue with receipt period
>= T never finances construction during the horizon (§4.4 last sentence) and
is reported as ``pending_revenue_after_horizon_inr``."""

NUMERIC_PRECISION = "exact integer INR arithmetic; no rounding in this engine"
"""Every monetary value is an integer INR. All engine operations are integer
sums/differences — no division, no floating point, no rounding."""

MIN_CASH_SEMANTICS = "minimum over {K_0} union {closing balances of periods 0..T-1}"
"""Matches the reference implementation: the trajectory starts at the initial
capital before period-0 processing."""

# ---------------------------------------------------------------------------
# DERIVED conventions (finance-owned definitions, pending team confirmation)
# ---------------------------------------------------------------------------
# These are defined strictly from confirmed quantities (Exp_t, Rev_t, K_t):

DERIVED = "derived (finance-owned, pending team confirmation)"
"""Provenance label: definition built only from confirmed quantities."""

# peak_capital_requirement_inr = max over t of (Exp_t - Rev_t)
#                              = initial_capital_inr - min_cash_balance_inr
# The minimum initial capital a plan needs at its worst point.
# Identity used: K_t = K_0 + Rev_t - Exp_t  =>  Exp_t - Rev_t = K_0 - K_t.
#
# cash_deficit_inr = max(0, peak_capital_requirement_inr - initial_capital_inr)
#                  = -min(0, min_cash_balance_inr)
# The capital shortfall below what the plan holds; 0 when all K_t >= 0.
#
# financially_feasible = (min_cash_balance_inr >= 0)  -- i.e., §4.4 holds for
# every recorded period. The verification report remains the authoritative
# plan-acceptance gate; this flag is an informational finance metric.
#
# livelihood penalty accrual timing: penalties are static per-configuration
# attributes with no timing defined in the mathematical model. The engine
# accrues them at the block's start period for per-period reporting; the
# TOTAL is independent of timing and matches the reference implementation.

# ---------------------------------------------------------------------------
# MISSING conventions — exact decisions required from the team
# ---------------------------------------------------------------------------

MISSING = "missing (team decision required)"
"""Provenance label: convention absent from every frozen source."""

REQUIRED_TEAM_DECISIONS: dict[str, str] = {
    "shock_rounding_rule": (
        "Replan 'construction_cost_increase' applies increase_basis_points to "
        "configuration costs (c * (1 + bps/10000)); the rounding rule for the "
        "shocked integer INR cost (floor/round/ceil) is defined nowhere. "
        "Required before the replan-finance phase; this engine does not apply shocks."
    ),
    "peak_capital_definition": (
        "Confirm 'peak capital requirement' = initial_capital - min_cash_balance "
        "(maximum of Exp_t - Rev_t) as the canonical definition."
    ),
    "livelihood_penalty_timing": (
        "Confirm accrual at start period for per-period reporting (totals "
        "unaffected)."
    ),
}


class FinanceConventionError(ValueError):
    """Raised when a computation would require a convention that is missing."""
