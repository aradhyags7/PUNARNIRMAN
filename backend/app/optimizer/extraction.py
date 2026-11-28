"""Schedule extraction and deterministic telemetry helpers."""

from __future__ import annotations

from collections import defaultdict

from ortools.sat.python import cp_model

from .constraints import VarKey
from .contracts import BlockConfiguration, Scenario, ScheduleItem
from .objectives import CostFn, default_cost_fn


def extract_schedule_from_solver(
    solver: cp_model.CpSolver,
    variables: dict[VarKey, cp_model.IntVar],
    cfg_map: dict[tuple[str, str], BlockConfiguration],
) -> list[ScheduleItem]:
    """Extract sorted ScheduleItem entries from a solved CP-SAT model."""
    items: list[ScheduleItem] = []
    for (bid, cid, start_t), var in variables.items():
        if solver.value(var) == 1:
            cfg = cfg_map[(bid, cid)]
            items.append(
                ScheduleItem(
                    block_id=bid,
                    configuration_id=cid,
                    start_period=start_t,
                    completion_period=start_t + cfg.duration_periods,
                )
            )
    items.sort(key=lambda item: (item.start_period, item.block_id, item.configuration_id))
    return items


def summarize_schedule_economics(
    scenario: Scenario,
    schedule: list[ScheduleItem],
    cost_fn: CostFn = default_cost_fn,
) -> dict[str, int]:
    """Compute summary cost, makespan, cash, and livelihood values for benchmarks."""
    block_map = {b.block_id: b for b in scenario.blocks}
    horizon = scenario.horizon_periods
    lag = scenario.finance_policy.sale_revenue_lag_periods

    total_cost = 0
    total_livelihood = 0
    makespan = 0
    pending_after_horizon = 0
    expenditures: dict[int, int] = defaultdict(int)
    revenues: dict[int, int] = defaultdict(int)

    for item in schedule:
        block = block_map[item.block_id]
        cfg = next(c for c in block.configurations if c.configuration_id == item.configuration_id)
        cost = cost_fn(block, cfg, item.start_period)
        total_cost += cost
        expenditures[item.start_period] += cost
        total_livelihood += cfg.livelihood_penalty
        makespan = max(makespan, item.completion_period)
        revenue_period = item.completion_period + lag
        if revenue_period <= horizon:
            revenues[revenue_period] += cfg.sale_revenue_inr
        else:
            pending_after_horizon += cfg.sale_revenue_inr

    # T includes terminal completions and due revenue but no new starts.
    cash = scenario.initial_capital_inr
    min_cash = cash
    for t in range(horizon + 1):
        cash += revenues.get(t, 0) - expenditures.get(t, 0)
        min_cash = min(min_cash, cash)

    return {
        "total_cost_inr": total_cost,
        "makespan_periods": makespan,
        "total_livelihood_penalty": total_livelihood,
        "realized_revenue_within_horizon_inr": sum(revenues.values()),
        "pending_revenue_after_horizon_inr": pending_after_horizon,
        "final_cash_balance_inr": cash,
        "min_cash_balance_inr": min_cash,
    }
