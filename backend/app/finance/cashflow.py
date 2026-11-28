"""Cash-flow engine (Step 4 of the finance pipeline).

Combines the construction and revenue ledgers with the scenario's initial
capital to produce one enriched ``PeriodState`` per period:

    opening + capital inflow + revenue received - construction expenditure
    = closing cash balance

Within a period, receipts are credited BEFORE expenditure is deducted
(§5 step 4 precedes step 7; matches the reference implementation).

The engine reports the actual trajectory: negative closing balances are
preserved (never clamped) so callers can measure deficits and feasibility
instead of receiving a silently sanitized result.
"""

from __future__ import annotations

from app.schemas import HousingCounts, PeriodState, ScheduleItem, Scenario

from .construction import compute_construction_ledger
from .revenue import compute_revenue_ledger


def compute_period_states(
    scenario: Scenario, schedule: list[ScheduleItem]
) -> list[PeriodState]:
    """Build one PeriodState per horizon period from (scenario, schedule).

    Periods are 0..horizon_periods-1. Initial capital lands in period 0 as a
    capital inflow before period-0 events. Livelihood penalties accrue at the
    block's start period (total is timing-independent, per conventions).
    """
    horizon = scenario.horizon_periods
    construction = compute_construction_ledger(scenario, schedule)
    revenue = compute_revenue_ledger(scenario, schedule)

    penalties_by_period = [0] * horizon
    completions_by_period: list[list[str]] = [[] for _ in range(horizon)]
    for item in schedule:
        penalties_by_period[item.start_period] += _penalty_of(scenario, item)
        if 0 <= item.completion_period < horizon:
            completions_by_period[item.completion_period].append(item.block_id)

    states: list[PeriodState] = []
    opening = 0
    for t in range(horizon):
        inflow = scenario.initial_capital_inr if t == 0 else 0
        expenditure = construction.period_expenditure_inr[t]
        received = revenue.received_by_period_inr[t]
        closing = opening + inflow + received - expenditure

        states.append(
            PeriodState(
                period=t,
                vacant_housing=_vacant_housing_for(scenario),
                available_crews=scenario.max_parallel_crews,
                opening_cash_balance_inr=opening,
                capital_inflow_inr=inflow,
                cash_balance_inr=closing,
                construction_expenditure_inr=expenditure,
                sale_revenue_inr=received,
                revenue_recognized_inr=revenue.recognized_by_period_inr[t],
                pending_revenue_inr=revenue.pending_at_period_end_inr[t],
                livelihood_penalty_inr=penalties_by_period[t],
                blocks_completed=completions_by_period[t],
            )
        )
        opening = closing

    return states


def _penalty_of(scenario: Scenario, item: ScheduleItem) -> int:
    block = next(b for b in scenario.blocks if b.block_id == item.block_id)
    cfg = next(
        c for c in block.configurations if c.configuration_id == item.configuration_id
    )
    return cfg.livelihood_penalty


def _vacant_housing_for(scenario: Scenario) -> HousingCounts:
    """Vacant housing recorded at end of period.

    Occupancy evolution is computed by the housing/verification replay, not
    finance; the finance engine records the initial vacant-housing snapshot so
    every period state is structurally complete. Downstream stages overwrite
    per-period values as the verified replay advances.
    """
    return HousingCounts(
        standard=scenario.starter_housing.standard,
        accessible=scenario.starter_housing.accessible,
        livelihood=scenario.starter_housing.livelihood,
    )
