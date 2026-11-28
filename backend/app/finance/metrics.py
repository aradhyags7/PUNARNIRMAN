"""Financial metrics aggregation (Step 5 of the finance pipeline).

Implements the required interface::

    calculate_metrics(scenario, period_states) -> PlanMetrics

The aggregation is a pure function of its inputs (deterministic, integer
arithmetic only) and never fabricates a value: if a required input is
missing or inconsistent it raises ``FinanceInputError`` instead of silently
producing a metric — in particular, financial feasibility is never asserted
when the cash trajectory is unavailable.

Period states must be engine-produced (``compute_period_states``) for the
optional enrichment fields (opening/inflow, pending revenue, penalties,
completions) to be populated.
"""

from __future__ import annotations

from app.schemas import PeriodState, PlanMetrics, Scenario


class FinanceInputError(ValueError):
    """Raised when inputs are missing or inconsistent for metric computation."""


def calculate_metrics(
    scenario: Scenario, period_states: list[PeriodState]
) -> PlanMetrics:
    """Aggregate engine-produced period states into the approved PlanMetrics."""
    if not period_states:
        raise FinanceInputError(
            "Cannot compute PlanMetrics without period states; a required "
            "financial input (the cash-flow trajectory) is missing."
        )
    horizon = scenario.horizon_periods
    if len(period_states) not in (horizon, horizon + 1):
        raise FinanceInputError(
            f"Expected {horizon} period states, with an optional terminal state, "
            f"got {len(period_states)}."
        )
    for index, state in enumerate(period_states):
        if state.period != index:
            raise FinanceInputError(
                f"Period states must be contiguous from 0; state {index} "
                f"has period={state.period}."
            )

    total_cost = sum(s.construction_expenditure_inr for s in period_states)
    realized = sum(s.sale_revenue_inr for s in period_states)
    pending = period_states[-1].pending_revenue_inr
    final_cash = period_states[-1].cash_balance_inr
    penalty = sum(s.livelihood_penalty_inr for s in period_states)

    # Min cash matches the reference implementation: the trajectory includes
    # the initial capital before period-0 processing (opening + inflow).
    min_cash = min(
        min(s.opening_cash_balance_inr + s.capital_inflow_inr for s in period_states),
        min(s.cash_balance_inr for s in period_states),
    )

    makespan = _derive_makespan(period_states, total_cost)

    return PlanMetrics(
        total_cost_inr=total_cost,
        makespan_periods=makespan,
        total_livelihood_penalty=penalty,
        realized_revenue_within_horizon_inr=realized,
        pending_revenue_after_horizon_inr=pending,
        final_cash_balance_inr=final_cash,
        min_cash_balance_inr=min_cash,
    )


def _derive_makespan(period_states: list[PeriodState], total_cost: int) -> int:
    """Makespan from recorded completions; raises on inconsistent inputs."""
    completion_periods = [
        s.period for s in period_states if s.blocks_completed
    ]
    seen: set[str] = set()
    for state in period_states:
        for block_id in state.blocks_completed:
            if block_id in seen:
                raise FinanceInputError(
                    f"Block '{block_id}' recorded as completing more than once."
                )
            seen.add(block_id)
    if completion_periods:
        return max(completion_periods)
    if total_cost > 0:
        raise FinanceInputError(
            "Construction expenditure was recorded but no block completions "
            "were recorded; cannot derive makespan from inconsistent inputs."
        )
    return 0
