"""Revenue engine (Step 3 of the finance pipeline).

Implements the approved revenue timing conventions:
- recognition period = ``completion_period`` (revenue is recognized when the
  block finishes construction);
- receipt period = ``completion_period + sale_revenue_lag_periods`` (revenue
  becomes available cash only after the payment lag).

Future or delayed revenue is NEVER treated as immediately available cash:
``received_by_period`` only counts receipts whose receipt period equals the
current period, and revenue with receipt period >= horizon is reported as
pending (it cannot finance construction during the horizon).
"""

from __future__ import annotations

from dataclasses import dataclass

from app.schemas import ScheduleItem, Scenario

from .construction import _resolve_schedule


@dataclass(frozen=True)
class RevenueLedger:
    """Per-period revenue series (length = horizon_periods)."""

    recognized_by_period_inr: tuple[int, ...]
    received_by_period_inr: tuple[int, ...]
    cumulative_received_inr: tuple[int, ...]
    pending_at_period_end_inr: tuple[int, ...]
    total_projected_revenue_inr: int
    realized_within_horizon_inr: int
    pending_after_horizon_inr: int

    @property
    def horizon_periods(self) -> int:
        return len(self.received_by_period_inr)


def compute_revenue_ledger(
    scenario: Scenario, schedule: list[ScheduleItem]
) -> RevenueLedger:
    """Compute the revenue ledger per the recognition/availability conventions."""
    horizon = scenario.horizon_periods
    lag = scenario.finance_policy.sale_revenue_lag_periods
    resolved = _resolve_schedule(scenario, schedule)

    recognized = [0] * horizon
    received = [0] * horizon
    total_projected = 0
    realized_within_horizon = 0
    pending_after_horizon = 0

    for item, _cost in resolved:
        block = next(b for b in scenario.blocks if b.block_id == item.block_id)
        cfg = next(
            c for c in block.configurations if c.configuration_id == item.configuration_id
        )
        revenue = cfg.sale_revenue_inr
        total_projected += revenue

        recognition_period = item.completion_period
        receipt_period = recognition_period + lag

        # Recognition is recorded only for in-horizon completions (period
        # states span 0..T-1); totals are unaffected.
        if 0 <= recognition_period < horizon:
            recognized[recognition_period] += revenue

        # Receipt timing: revenue is available cash ONLY at its receipt period.
        if receipt_period < horizon:
            received[receipt_period] += revenue
            realized_within_horizon += revenue
        else:
            pending_after_horizon += revenue

    cumulative_received: list[int] = []
    running = 0
    for amount in received:
        running += amount
        cumulative_received.append(running)

    # Pending at end of period t: projected revenue whose receipt period is
    # after t (i.e., not yet received and not yet available to finance).
    # Identity: pending[t] = total_projected - cumulative_received[t].
    pending_at_end = tuple(total_projected - c for c in cumulative_received)

    return RevenueLedger(
        recognized_by_period_inr=tuple(recognized),
        received_by_period_inr=tuple(received),
        cumulative_received_inr=tuple(cumulative_received),
        pending_at_period_end_inr=pending_at_end,
        total_projected_revenue_inr=total_projected,
        realized_within_horizon_inr=realized_within_horizon,
        pending_after_horizon_inr=pending_after_horizon,
    )
