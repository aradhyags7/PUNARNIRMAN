"""Step 1 of verification: event reconstruction.

Rebuilds the §5 event stream from a raw ``ScheduleResult``. The frozen
contract carries only ``ScheduleItem`` records — no events and no period
states — so every event here is reconstructed from ``(block_id,
configuration_id, start_period, completion_period)`` plus scenario values.
The optimizer's status flag and diagnostics are never consulted.

Event ordering within a period (``order_index`` = §5 step number):

    1  construction_completion     at completion_period
    2  crew_release                at completion_period
    3  housing_capacity_credit     at completion_period
    4  sale_revenue_credit         at completion_period + lag
    5  construction_start          at start_period
    6  housing_allocation          at start_period (displacement)
    7  expenditure_deduction       at start_period
    8  crew_reservation            at start_period
"""

from __future__ import annotations

from app.schemas import (
    Block,
    BlockConfiguration,
    CostIncreaseDisruption,
    ScheduleEvent,
    ScheduleEventType,
    ScheduleItem,
    ScheduleResult,
    Scenario,
    coerce_schedule_result,
)

from .disruption import expenditure_at

CANONICAL_EVENT_ORDER: dict[ScheduleEventType, int] = {
    ScheduleEventType.CONSTRUCTION_COMPLETION: 1,
    ScheduleEventType.CREW_RELEASE: 2,
    ScheduleEventType.HOUSING_CAPACITY_CREDIT: 3,
    ScheduleEventType.SALE_REVENUE_CREDIT: 4,
    ScheduleEventType.CONSTRUCTION_START: 5,
    ScheduleEventType.HOUSING_ALLOCATION: 6,
    ScheduleEventType.EXPENDITURE_DEDUCTION: 7,
    ScheduleEventType.CREW_RESERVATION: 8,
}
"""Canonical §5 step number for each event type (order_index within a period)."""


def parse_schedule_result(
    scenario: Scenario,
    schedule_result: ScheduleResult | dict,
    *,
    disruption: CostIncreaseDisruption | None = None,
) -> list[ScheduleEvent]:
    """Reconstruct the §5 event stream from a raw ScheduleResult.

    Faithful to the frozen contract: events are emitted exactly as implied by
    the schedule items. Unknown references still produce events so the
    reference checks can report them; payloads derived from the unknown side
    are ``None`` (an unknown configuration empties the cost/revenue/crew/
    rehab payloads, while the block-derived housing allocation stays known).
    The parser itself never rejects input — rejection is the checks' job.
    """
    result = coerce_schedule_result(schedule_result)
    events: list[ScheduleEvent] = []
    for item in result.schedule:
        events.extend(_events_for_item(scenario, item, disruption))
    events.sort(key=_event_sort_key)
    return events


def _events_for_item(
    scenario: Scenario, item: ScheduleItem, disruption: CostIncreaseDisruption | None
) -> list[ScheduleEvent]:
    block = next((b for b in scenario.blocks if b.block_id == item.block_id), None)
    cfg = _configuration_of(block, item.configuration_id)
    lag = scenario.finance_policy.sale_revenue_lag_periods
    receipt_period = item.completion_period + lag

    capacity = cfg.rehab_capacity if cfg else None
    existing = block.existing_households if block else None

    return [
        ScheduleEvent(
            period=item.completion_period,
            order_index=CANONICAL_EVENT_ORDER[ScheduleEventType.CONSTRUCTION_COMPLETION],
            event_type=ScheduleEventType.CONSTRUCTION_COMPLETION,
            block_id=item.block_id,
            configuration_id=item.configuration_id,
        ),
        ScheduleEvent(
            period=item.completion_period,
            order_index=CANONICAL_EVENT_ORDER[ScheduleEventType.CREW_RELEASE],
            event_type=ScheduleEventType.CREW_RELEASE,
            block_id=item.block_id,
            configuration_id=item.configuration_id,
            crew_count=cfg.crew_requirement if cfg else None,
        ),
        ScheduleEvent(
            period=item.completion_period,
            order_index=CANONICAL_EVENT_ORDER[
                ScheduleEventType.HOUSING_CAPACITY_CREDIT
            ],
            event_type=ScheduleEventType.HOUSING_CAPACITY_CREDIT,
            block_id=item.block_id,
            configuration_id=item.configuration_id,
            housing=capacity,
        ),
        ScheduleEvent(
            period=receipt_period,
            order_index=CANONICAL_EVENT_ORDER[ScheduleEventType.SALE_REVENUE_CREDIT],
            event_type=ScheduleEventType.SALE_REVENUE_CREDIT,
            block_id=item.block_id,
            configuration_id=item.configuration_id,
            amount_inr=cfg.sale_revenue_inr if cfg else None,
        ),
        ScheduleEvent(
            period=item.start_period,
            order_index=CANONICAL_EVENT_ORDER[ScheduleEventType.CONSTRUCTION_START],
            event_type=ScheduleEventType.CONSTRUCTION_START,
            block_id=item.block_id,
            configuration_id=item.configuration_id,
        ),
        ScheduleEvent(
            period=item.start_period,
            order_index=CANONICAL_EVENT_ORDER[ScheduleEventType.HOUSING_ALLOCATION],
            event_type=ScheduleEventType.HOUSING_ALLOCATION,
            block_id=item.block_id,
            configuration_id=item.configuration_id,
            housing=existing,
        ),
        ScheduleEvent(
            period=item.start_period,
            order_index=CANONICAL_EVENT_ORDER[
                ScheduleEventType.EXPENDITURE_DEDUCTION
            ],
            event_type=ScheduleEventType.EXPENDITURE_DEDUCTION,
            block_id=item.block_id,
            configuration_id=item.configuration_id,
            amount_inr=expenditure_at(cfg.total_cost_inr, item.start_period, disruption) if cfg else None,
        ),
        ScheduleEvent(
            period=item.start_period,
            order_index=CANONICAL_EVENT_ORDER[ScheduleEventType.CREW_RESERVATION],
            event_type=ScheduleEventType.CREW_RESERVATION,
            block_id=item.block_id,
            configuration_id=item.configuration_id,
            crew_count=cfg.crew_requirement if cfg else None,
        ),
    ]


def _configuration_of(
    block: Block | None, configuration_id: str
) -> BlockConfiguration | None:
    if block is None:
        return None
    return next(
        (c for c in block.configurations if c.configuration_id == configuration_id),
        None,
    )


def _event_sort_key(event: ScheduleEvent) -> tuple:
    # Deterministic total order: period, then §5 step, then identity.
    return (
        event.period,
        event.order_index,
        event.block_id or "",
        event.configuration_id or "",
    )
