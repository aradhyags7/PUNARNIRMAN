"""PUNARNIRMAN financial calculation engine.

Pipeline (Steps 2-6 of the finance phase):

    schedule ─┬─> compute_construction_ledger ─────────┐
              └─> compute_revenue_ledger ──────┐       │
                                               v       v
                              compute_period_states(scenario, schedule)
                                               │
                                               v
                    calculate_metrics(scenario, period_states) -> PlanMetrics
                                               │
                                               v
                    build_financial_breakdown(scenario, schedule, period_states)

The engine computes the financial consequences of an approved schedule; it
never touches the optimizer's objective function or constraints. All
calculations are deterministic and use exact integer INR arithmetic.
"""

from .cashflow import compute_period_states
from .construction import ConstructionLedger, compute_construction_ledger
from .conventions import (
    CASH_BALANCE_INTERPRETATION,
    CONFIRMED,
    CONSTRUCTION_PAYMENT_PROFILE,
    CURRENCY,
    DERIVED,
    INITIAL_CAPITAL_TIMING,
    MISSING,
    MIN_CASH_SEMANTICS,
    NUMERIC_PRECISION,
    PERIOD_DURATION_MONTHS,
    PERIOD_INDEXING,
    REALIZED_VS_PENDING,
    REQUIRED_TEAM_DECISIONS,
    REVENUE_CREDITED_BEFORE_EXPENDITURE,
    REVENUE_RECEIPT_PERIOD,
    REVENUE_RECOGNITION_PERIOD,
    FinanceConventionError,
)
from .metrics import FinanceInputError, calculate_metrics
from .reports import (
    FinancialBreakdown,
    FinancialTotals,
    PeriodFinancialRecord,
    build_financial_breakdown,
)
from .revenue import RevenueLedger, compute_revenue_ledger

__all__ = [
    "compute_construction_ledger",
    "ConstructionLedger",
    "compute_revenue_ledger",
    "RevenueLedger",
    "compute_period_states",
    "calculate_metrics",
    "build_financial_breakdown",
    "FinancialBreakdown",
    "FinancialTotals",
    "PeriodFinancialRecord",
    "FinanceConventionError",
    "FinanceInputError",
    "CURRENCY",
    "CONSTRUCTION_PAYMENT_PROFILE",
    "PERIOD_INDEXING",
    "PERIOD_DURATION_MONTHS",
    "REVENUE_RECOGNITION_PERIOD",
    "REVENUE_RECEIPT_PERIOD",
    "REVENUE_CREDITED_BEFORE_EXPENDITURE",
    "INITIAL_CAPITAL_TIMING",
    "CASH_BALANCE_INTERPRETATION",
    "REALIZED_VS_PENDING",
    "NUMERIC_PRECISION",
    "MIN_CASH_SEMANTICS",
    "CONFIRMED",
    "DERIVED",
    "MISSING",
    "REQUIRED_TEAM_DECISIONS",
]
