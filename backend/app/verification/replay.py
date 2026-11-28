"""Step 2 of verification: the independent period replay.

``replay_schedule`` reconstructs the ENTIRE period trajectory — housing
cascade (§4.2), crews (§4.3), cash (§4.4) — from the reconstructed event
stream alone, applying the §5 within-period ordering step by step. The
frozen ``ScheduleResult`` carries no period states, and the optimizer's
status/diagnostics are never consulted, so nothing here can be "copied":
every recorded value is recomputed from schedule events.

The replay is total: invalid schedules still produce period states (with
over-allocated vacancy/crews clamped to zero for recording), because the
verifier's job is to REPORT violations with reconstructed evidence, not to
crash on them. The checks in ``checks.py`` recompute the same quantities
analytically and flag every violation with expected/actual values.
"""

from __future__ import annotations

from collections import defaultdict

from app.schemas import (
    HOUSING_CATEGORIES,
    HousingCounts,
    PeriodState,
    ScheduleEvent,
    ScheduleEventType,
    ScheduleResult,
    Scenario,
    coerce_scenario,
)

from .event_parser import parse_schedule_result
from .invariants import projected_revenue


def replay_schedule(
    scenario: Scenario | dict, schedule_result: ScheduleResult | dict
) -> list[PeriodState]:
    """Independently replay a raw ScheduleResult into per-period states.

    Returns exactly ``scenario.horizon_periods`` states (periods 0..T-1).
    """
    scenario = coerce_scenario(scenario)
    return replay_events(scenario, parse_schedule_result(scenario, schedule_result))


def replay_events(
    scenario: Scenario | dict, events: list[ScheduleEvent], *, include_terminal: bool = False
) -> list[PeriodState]:
    """Replay an event stream into per-period states (§5 step 9 per period)."""
    scenario = coerce_scenario(scenario)
    horizon = scenario.horizon_periods

    by_period: dict[int, list[ScheduleEvent]] = defaultdict(list)
    for event in events:
        by_period[event.period].append(event)
    for period in by_period:
        by_period[period].sort(key=lambda e: (e.order_index, e.block_id or ""))

    vacant = _counts_of(scenario.starter_housing)
    capacity = dict(vacant)
    displaced = _zero_counts()
    active_crews = 0
    total_projected = projected_revenue(events)
    received_cumulative = 0

    states: list[PeriodState] = []
    opening = 0
    for t in range(horizon + int(include_terminal)):
        inflow = scenario.initial_capital_inr if t == 0 else 0
        expenditure = 0
        received = 0
        recognized = 0
        penalty = 0
        completed: list[str] = []

        for event in by_period.get(t, ()):
            kind = event.event_type
            if kind is ScheduleEventType.CONSTRUCTION_COMPLETION:
                completed.append(event.block_id or "")
                recognized += _revenue_of(scenario, event)
            elif kind is ScheduleEventType.CREW_RELEASE:
                active_crews -= event.crew_count or 0
            elif kind is ScheduleEventType.HOUSING_CAPACITY_CREDIT:
                for q, count in _counts_of(event.housing).items():
                    vacant[q] += count
                    capacity[q] += count
            elif kind is ScheduleEventType.SALE_REVENUE_CREDIT:
                received += event.amount_inr or 0
            elif kind is ScheduleEventType.HOUSING_ALLOCATION:
                for q, count in _counts_of(event.housing).items():
                    displaced[q] += count
                    vacant[q] -= count
            elif kind is ScheduleEventType.EXPENDITURE_DEDUCTION:
                expenditure += event.amount_inr or 0
            elif kind is ScheduleEventType.CREW_RESERVATION:
                active_crews += event.crew_count or 0
            elif kind is ScheduleEventType.CONSTRUCTION_START:
                penalty += _penalty_of(scenario, event)

        received_cumulative += received
        pending = total_projected - received_cumulative
        closing = opening + inflow + received - expenditure

        # Vacancy/crews are clamped for recording only: over-allocation is a
        # constraint violation reported by the checks with exact numbers, not
        # something the replay may crash on (PeriodState requires >= 0).
        states.append(
            PeriodState(
                period=t,
                vacant_housing=HousingCounts(
                    **{q: max(0, vacant[q]) for q in HOUSING_CATEGORIES}
                ),
                available_crews=max(0, scenario.max_parallel_crews - active_crews),
                opening_cash_balance_inr=opening,
                capital_inflow_inr=inflow,
                cash_balance_inr=closing,
                construction_expenditure_inr=expenditure,
                sale_revenue_inr=received,
                revenue_recognized_inr=recognized,
                pending_revenue_inr=pending,
                livelihood_penalty_inr=penalty,
                blocks_completed=completed,
                displaced_households=HousingCounts(**dict(displaced)),
                housing_capacity=HousingCounts(**dict(capacity)),
            )
        )
        opening = closing

    return states


def _counts_of(housing: HousingCounts | None) -> dict[str, int]:
    if housing is None:
        return _zero_counts()
    return housing.as_dict()


def _zero_counts() -> dict[str, int]:
    return {q: 0 for q in HOUSING_CATEGORIES}


def _revenue_of(scenario: Scenario, event: ScheduleEvent) -> int:
    """Sale revenue recognized when construction completes (in-horizon only)."""
    cfg = _configuration_of(scenario, event)
    return cfg.sale_revenue_inr if cfg else 0


def _penalty_of(scenario: Scenario, event: ScheduleEvent) -> int:
    """Livelihood penalty accrues at the block's start period (total is
    timing-independent, per the finance conventions)."""
    cfg = _configuration_of(scenario, event)
    return cfg.livelihood_penalty if cfg else 0


def _configuration_of(scenario: Scenario, event: ScheduleEvent):
    block = next(
        (b for b in scenario.blocks if b.block_id == event.block_id), None
    )
    if block is None:
        return None
    return next(
        (c for c in block.configurations if c.configuration_id == event.configuration_id),
        None,
    )
