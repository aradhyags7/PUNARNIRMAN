"""Independent mathematical reconstructions of the §4 quantities.

Every function here recomputes a §4/§5 quantity DIRECTLY from the event
stream — never from the optimizer's results and never from replayed period
states. The checks in ``checks.py`` are built exclusively on these
reconstructions, which makes the verifier immune to whatever the optimizer
reported (its status flag and diagnostics are not even inputs here).

Reconstructions (mathematical_model.md):
- ``displaced_by_period``    D_{q,t} = sum of households whose start tau <= t (§4.2)
- ``capacity_by_period``     S_q + Cap_{q,t}, completions credited at tau + d <= t (§4.2)
- ``active_crews_by_period`` reserved (tau <= t) - released (tau + d <= t) (§4.3; a
                             project completing at t releases crews before starts at t)
- ``expenditure_by_period``  upfront cost deducted at start_period (§5 step 7)
- ``revenue_received_by_period`` receipt at completion + lag (§4.4 Rev_t)
- ``cash_trajectory``        K_t = K_0 + Rev_t - Exp_t (§4.4)
"""

from __future__ import annotations

from app.finance.conventions import (
    CASH_BALANCE_INTERPRETATION,
    INITIAL_CAPITAL_TIMING,
    MIN_CASH_SEMANTICS,
    REVENUE_RECEIPT_PERIOD,
)
from app.schemas import (
    HOUSING_CATEGORIES,
    HousingCounts,
    ScheduleEvent,
    ScheduleEventType,
    Scenario,
)

# Approved financial timing conventions this module applies (app.finance.
# conventions — the single authoritative source; cited, never duplicated).
APPLIED_CONVENTIONS: dict[str, str] = {
    "initial_capital_timing": INITIAL_CAPITAL_TIMING,
    "revenue_receipt_period": REVENUE_RECEIPT_PERIOD,
    "cash_balance_interpretation": CASH_BALANCE_INTERPRETATION,
    "min_cash_semantics": MIN_CASH_SEMANTICS,
}

# ---------------------------------------------------------------------------
# MISSING model conventions — exact decisions required from the team.
# The verifier never invents a constraint: checks whose constraint is absent
# from the frozen model are reported as not_applicable and cite these entries.
# ---------------------------------------------------------------------------

MISSING_MODEL_CONVENTIONS: dict[str, str] = {
    "temporary_accommodation_capacity": (
        "mathematical_model.md v1.0 defines no temporary/transit accommodation "
        "capacity: displaced households are rehoused directly into vacant "
        "permanent housing (starter + completed rehabilitation capacity, "
        "§4.2/§5 step 6). Enforcing a temporary accommodation capacity needs a "
        "team decision adding the parameter (capacity per category, holding "
        "duration, cost) to the frozen contract first."
    ),
}


def _zero_counts() -> dict[str, int]:
    return {q: 0 for q in HOUSING_CATEGORIES}


def _counts_of(housing: HousingCounts | None) -> dict[str, int]:
    if housing is None:
        return _zero_counts()
    return housing.as_dict()


def starts_by_period(events: list[ScheduleEvent], horizon: int) -> list[list[ScheduleEvent]]:
    """CONSTRUCTION_START events per period (0..horizon-1), §5-sorted."""
    return _events_by_period(events, ScheduleEventType.CONSTRUCTION_START, horizon)


def _events_by_period(
    events: list[ScheduleEvent], event_type: ScheduleEventType, horizon: int
) -> list[list[ScheduleEvent]]:
    buckets: list[list[ScheduleEvent]] = [[] for _ in range(horizon)]
    for event in events:
        if event.event_type is event_type and 0 <= event.period < horizon:
            buckets[event.period].append(event)
    return buckets


def displaced_by_period(
    events: list[ScheduleEvent], horizon: int
) -> list[dict[str, int]]:
    """Cumulative D_{q,t}: households of every block whose start tau <= t (§4.2).
    Displacement is carried by the HOUSING_ALLOCATION event (§5 step 6)."""
    cumulative = _zero_counts()
    series: list[dict[str, int]] = []
    for allocations in _events_by_period(
        events, ScheduleEventType.HOUSING_ALLOCATION, horizon
    ):
        for event in allocations:
            for q, count in _counts_of(event.housing).items():
                cumulative[q] += count
        series.append(dict(cumulative))
    return series


def capacity_by_period(
    scenario: Scenario, events: list[ScheduleEvent], horizon: int
) -> list[dict[str, int]]:
    """Cumulative S_q + Cap_{q,t}: starter housing plus rehab capacity of
    every block completing at tau + d <= t (§4.2; completion credits precede
    same-period starts, §5 steps 3 -> 5)."""
    cumulative = _counts_of(scenario.starter_housing)
    series: list[dict[str, int]] = []
    for credits in _events_by_period(
        events, ScheduleEventType.HOUSING_CAPACITY_CREDIT, horizon
    ):
        for event in credits:
            for q, count in _counts_of(event.housing).items():
                cumulative[q] += count
        series.append(dict(cumulative))
    return series


def active_crews_by_period(
    events: list[ScheduleEvent], horizon: int
) -> list[int]:
    """Active crews at the END of period t (§4.3): reserved (tau <= t) minus
    released (tau + d <= t). Same-period releases precede reservations
    (§5 steps 2 -> 8), so the sums are order-independent."""
    reserved = 0
    released = 0
    series: list[int] = []
    by_period = _group_by_period(events, horizon)
    for t in range(horizon):
        for event in by_period[t]:
            if event.event_type is ScheduleEventType.CREW_RESERVATION:
                reserved += event.crew_count or 0
            elif event.event_type is ScheduleEventType.CREW_RELEASE:
                released += event.crew_count or 0
        series.append(reserved - released)
    return series


def _group_by_period(
    events: list[ScheduleEvent], horizon: int
) -> list[list[ScheduleEvent]]:
    buckets: list[list[ScheduleEvent]] = [[] for _ in range(horizon)]
    for event in events:
        if 0 <= event.period < horizon:
            buckets[event.period].append(event)
    return buckets


def expenditure_by_period(
    events: list[ScheduleEvent], horizon: int
) -> list[int]:
    """Upfront expenditure deducted at each start period (§5 step 7)."""
    series = [0] * horizon
    for event in events:
        if (
            event.event_type is ScheduleEventType.EXPENDITURE_DEDUCTION
            and 0 <= event.period < horizon
        ):
            series[event.period] += event.amount_inr or 0
    return series


def revenue_received_by_period(
    events: list[ScheduleEvent], horizon: int
) -> list[int]:
    """Revenue credited at its receipt period completion + lag (§4.4 Rev_t).
    Receipts at period >= horizon never finance construction (§4.4)."""
    series = [0] * horizon
    for event in events:
        if (
            event.event_type is ScheduleEventType.SALE_REVENUE_CREDIT
            and 0 <= event.period < horizon
        ):
            series[event.period] += event.amount_inr or 0
    return series


def projected_revenue(events: list[ScheduleEvent]) -> int:
    """Sum of every sale revenue credit implied by the event stream."""
    return sum(
        event.amount_inr or 0
        for event in events
        if event.event_type is ScheduleEventType.SALE_REVENUE_CREDIT
    )


def total_expenditure(events: list[ScheduleEvent]) -> int:
    """Sum of every upfront expenditure deduction in the event stream."""
    return sum(
        event.amount_inr or 0
        for event in events
        if event.event_type is ScheduleEventType.EXPENDITURE_DEDUCTION
    )


def cash_trajectory(
    scenario: Scenario, events: list[ScheduleEvent], *, include_terminal: bool = False
) -> list[int]:
    """K_t = K_0 + Rev_t - Exp_t for every recorded period (§4.4).

    Matches the approved conventions: initial capital lands at period 0
    (``INITIAL_CAPITAL_TIMING``); revenue is credited only at its receipt
    period (``REVENUE_RECEIPT_PERIOD``).
    """
    length = scenario.horizon_periods + int(include_terminal)
    revenue = revenue_received_by_period(events, length)
    expenditure = expenditure_by_period(events, length)
    k0 = scenario.initial_capital_inr
    balance = k0
    series: list[int] = []
    for t in range(length):
        balance += revenue[t] - expenditure[t]
        series.append(balance)
    return series


def min_cash_balance(scenario: Scenario, events: list[ScheduleEvent]) -> int:
    """Minimum over {K_0} union {closing balances} (``MIN_CASH_SEMANTICS``)."""
    return min([scenario.initial_capital_inr] + cash_trajectory(scenario, events))
