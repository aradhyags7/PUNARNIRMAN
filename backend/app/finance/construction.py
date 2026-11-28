"""Construction cost engine (Step 2 of the finance pipeline).

Implements the approved payment profile from ``app.finance.conventions``:
the full ``total_cost_inr`` of the chosen configuration is expended UPFRONT
at the block's ``start_period``. Computes total cost, period-wise and
cumulative expenditure, and the remaining construction commitment per period.

This module computes costs only — it never touches the optimizer's objective
function or constraints. Cost inputs are read from the frozen Scenario
configurations; no value is fabricated.
"""

from __future__ import annotations

from dataclasses import dataclass

from app.schemas import ScheduleItem, Scenario

from .conventions import FinanceConventionError


@dataclass(frozen=True)
class ConstructionLedger:
    """Per-period construction expenditure series (length = horizon_periods)."""

    period_expenditure_inr: tuple[int, ...]
    cumulative_expenditure_inr: tuple[int, ...]
    remaining_commitment_inr: tuple[int, ...]
    total_cost_inr: int

    @property
    def horizon_periods(self) -> int:
        return len(self.period_expenditure_inr)


def _resolve_schedule(scenario: Scenario, schedule: list[ScheduleItem]) -> list[tuple[ScheduleItem, int]]:
    """Validate referential integrity and resolve each item to its cost.

    Returns (item, cost_inr) pairs. Raises FinanceConventionError on unknown
    block/configuration references, duplicate block entries, or starts outside
    the horizon — the engine never fabricates a cost for an unresolvable item.
    """
    block_map = {block.block_id: block for block in scenario.blocks}
    horizon = scenario.horizon_periods
    resolved: list[tuple[ScheduleItem, int]] = []
    seen_blocks: set[str] = set()

    for item in schedule:
        block = block_map.get(item.block_id)
        if block is None:
            raise FinanceConventionError(
                f"Schedule references unknown block_id '{item.block_id}'"
            )
        if item.block_id in seen_blocks:
            raise FinanceConventionError(
                f"Schedule contains duplicate entry for block_id '{item.block_id}'"
            )
        seen_blocks.add(item.block_id)

        cfg = next(
            (c for c in block.configurations if c.configuration_id == item.configuration_id),
            None,
        )
        if cfg is None:
            raise FinanceConventionError(
                f"Block '{item.block_id}' has no configuration '{item.configuration_id}'"
            )
        if item.start_period >= horizon:
            raise FinanceConventionError(
                f"Block '{item.block_id}' starts at period {item.start_period}, "
                f"outside the horizon (0..{horizon - 1})"
            )
        resolved.append((item, cfg.total_cost_inr))
    return resolved


def compute_construction_ledger(
    scenario: Scenario, schedule: list[ScheduleItem]
) -> ConstructionLedger:
    """Compute the construction expenditure ledger per the upfront convention."""
    horizon = scenario.horizon_periods
    period_expenditure = [0] * horizon
    resolved = _resolve_schedule(scenario, schedule)

    total_cost = 0
    for item, cost in resolved:
        period_expenditure[item.start_period] += cost
        total_cost += cost

    cumulative: list[int] = []
    running = 0
    for expenditure in period_expenditure:
        running += expenditure
        cumulative.append(running)

    # Remaining commitment after period t: cost of blocks starting after t.
    remaining = [total_cost] * horizon
    for item, cost in resolved:
        for t in range(item.start_period, horizon):
            remaining[t] -= cost

    return ConstructionLedger(
        period_expenditure_inr=tuple(period_expenditure),
        cumulative_expenditure_inr=tuple(cumulative),
        remaining_commitment_inr=tuple(remaining),
        total_cost_inr=total_cost,
    )
