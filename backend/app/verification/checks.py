"""Step 3 of verification: independent constraint checks.

Every check recomputes its §4/§5 quantity from the reconstructed event
stream (``invariants.py``) — never from optimizer results, period states, or
the optimizer's feasibility flag. Checks never invent constraints: the one
task-listed item absent from the frozen model (temporary accommodation) is
reported as ``not_applicable`` with a cited team decision.

Check identifiers and their sources:

    1   required_blocks_exactly_once             §4.1
    2   no_duplicate_block_scheduling            §4.1
    3   valid_block_references                   §3 (block ids in scenario)
    4   valid_configuration_references           §3 (config ids in block)
    5   construction_duration_matches_config     §3 (completion = start + d)
    6   construction_completes_within_horizon    §3 (tau + d <= T)
    7   housing_capacity_before_displacement     §4.2 (D <= S + Cap)
    8   housing_compatibility_allocation         §5 step 6 (compatible units)
    9   temporary_accommodation_capacity         NOT DEFINED in model v1.0
    10  crew_capacity_not_exceeded               §4.3
    11  cash_balance_nonnegative                 §4.4
    12  revenue_receipt_timing                   §4.4 + §5 step 4
    13  event_ordering_within_period             §5
    14  event_consistency                        §5
    15  scenario_land_eligibility                scenario block contract
    16  final_rehabilitation_accounting           §4.1 + §4.2
"""

from __future__ import annotations

from app.schemas import (
    HOUSING_CATEGORIES,
    CostIncreaseDisruption,
    LandStatus,
    ScheduleEvent,
    ScheduleEventType,
    ScheduleResult,
    Scenario,
    VerificationCheck,
)

from . import diagnostics as diag
from .disruption import expenditure_at
from .event_parser import CANONICAL_EVENT_ORDER
from .invariants import (
    MISSING_MODEL_CONVENTIONS,
    active_crews_by_period,
    capacity_by_period,
    cash_trajectory,
    displaced_by_period,
)


def run_checks(
    scenario: Scenario,
    events: list[ScheduleEvent],
    *,
    disruption: CostIncreaseDisruption | None = None,
) -> list[VerificationCheck]:
    """Run every applicable check; return one VerificationCheck per constraint."""
    return [
        _check_required_blocks_exactly_once(scenario, events),
        _check_no_duplicate_scheduling(scenario, events),
        _check_valid_block_references(scenario, events),
        _check_scenario_land_eligibility(scenario, events),
        _check_valid_configuration_references(scenario, events),
        _check_duration_matches_configuration(scenario, events),
        _check_completes_within_horizon(scenario, events),
        _check_housing_cascade(scenario, events),
        _check_compatibility_allocation(scenario, events),
        _check_final_rehabilitation_accounting(scenario, events),
        _check_temporary_accommodation(scenario, events),
        _check_crew_capacity(scenario, events),
        _check_cash_nonnegative(scenario, events),
        _check_revenue_receipt_timing(scenario, events),
        _check_event_ordering(events),
        _check_event_consistency(scenario, events, disruption),
    ]


def scenario_identity_check(
    scenario: Scenario, schedule_result: ScheduleResult
) -> VerificationCheck:
    """The result must claim the scenario it is verified against."""
    claimed = schedule_result.scenario_id
    passed = claimed == scenario.scenario_id
    return VerificationCheck(
        check_id="scenario_identity_matches",
        constraint_ref="1",
        passed=passed,
        message=None if passed else f"Result claims scenario '{claimed}'",
        block_ids=[],
        periods=[],
        expected=f"scenario_id == '{scenario.scenario_id}'",
        actual=f"scenario_id == '{claimed}'",
        explanation=(
            None
            if passed
            else f"The schedule result claims scenario '{claimed}', but it was "
            f"verified against scenario '{scenario.scenario_id}'."
        ),
    )


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------


def _events_of_type(
    events: list[ScheduleEvent], event_type: ScheduleEventType
) -> list[ScheduleEvent]:
    return [e for e in events if e.event_type is event_type]


def _pair_key(event: ScheduleEvent) -> tuple[str | None, str | None]:
    return (event.block_id, event.configuration_id)


def _group_by_key(
    events: list[ScheduleEvent],
) -> dict[tuple[str | None, str | None], dict[ScheduleEventType, list[ScheduleEvent]]]:
    grouped: dict = {}
    for event in events:
        key = _pair_key(event)
        if key not in grouped:
            grouped[key] = {}
        grouped[key].setdefault(event.event_type, []).append(event)
    return grouped


def _required_blocks(scenario: Scenario) -> set[str]:
    return {b.block_id for b in scenario.blocks if b.required_redevelopment}


def _lookup_config(scenario: Scenario, event: ScheduleEvent):
    block = next((b for b in scenario.blocks if b.block_id == event.block_id), None)
    if block is None:
        return None
    return next(
        (c for c in block.configurations if c.configuration_id == event.configuration_id),
        None,
    )


def _fail(
    check_id: str,
    constraint_ref: str,
    message: str,
    *,
    block_ids: list[str] | None = None,
    periods: list[int] | None = None,
    expected: str | None = None,
    actual: str | None = None,
    explanation: str | None = None,
    severity: str = "error",
) -> VerificationCheck:
    return VerificationCheck(
        check_id=check_id,
        constraint_ref=constraint_ref,
        passed=False,
        message=message,
        severity=severity,
        block_ids=block_ids or [],
        periods=periods or [],
        expected=expected,
        actual=actual,
        explanation=explanation,
    )


def _pass(check_id: str, constraint_ref: str, message: str) -> VerificationCheck:
    return VerificationCheck(
        check_id=check_id,
        constraint_ref=constraint_ref,
        passed=True,
        message=message,
    )


# ---------------------------------------------------------------------------
# 1 + 2: scheduling coverage (§4.1)
# ---------------------------------------------------------------------------


def _start_counts(
    events: list[ScheduleEvent],
) -> dict[str, list[ScheduleEvent]]:
    counts: dict[str, list[ScheduleEvent]] = {}
    for event in _events_of_type(events, ScheduleEventType.CONSTRUCTION_START):
        counts.setdefault(event.block_id or "", []).append(event)
    return counts


def _check_required_blocks_exactly_once(
    scenario: Scenario, events: list[ScheduleEvent]
) -> VerificationCheck:
    required = _required_blocks(scenario)
    counts = _start_counts(events)
    scheduled = set(counts)
    missing = sorted(required - scheduled)
    extra = sorted(scheduled - required)
    if not missing and not extra:
        return _pass(
            "required_blocks_exactly_once",
            "4.1",
            f"All {len(required)} required blocks are scheduled.",
        )
    problems = []
    if missing:
        problems.append(f"missing required blocks: {', '.join(missing)}")
    if extra:
        problems.append(f"scheduled blocks not requiring redevelopment: {', '.join(extra)}")
    return _fail(
        "required_blocks_exactly_once",
        "4.1",
        "; ".join(problems),
        block_ids=missing + extra,
        periods=sorted({e.period for e in _events_of_type(events, ScheduleEventType.CONSTRUCTION_START)}),
        expected="every required redevelopment block scheduled exactly once and no other block scheduled",
        actual="; ".join(problems),
        explanation=(
            f"The schedule does not cover every required block exactly once: "
            f"{'; '.join(problems)} (§4.1)."
        ),
    )


def _check_no_duplicate_scheduling(
    scenario: Scenario, events: list[ScheduleEvent]
) -> VerificationCheck:
    counts = _start_counts(events)
    duplicates = sorted(block for block, starts in counts.items() if len(starts) > 1)
    if not duplicates:
        return _pass("no_duplicate_block_scheduling", "4.1", "No block is scheduled twice.")
    periods = sorted({e.period for e in _events_of_type(events, ScheduleEventType.CONSTRUCTION_START) if (e.block_id or "") in duplicates})
    details = [
        f"{block} scheduled {len(counts[block])} times (starts at "
        f"{', '.join(str(e.period) for e in counts[block])})"
        for block in duplicates
    ]
    return _fail(
        "no_duplicate_block_scheduling",
        "4.1",
        "; ".join(details),
        block_ids=duplicates,
        periods=periods,
        expected="each block scheduled at most once",
        actual="; ".join(details),
        explanation=f"Blocks were scheduled more than once: {'; '.join(details)}. Each required block must have exactly one construction start (§4.1).",
    )


# ---------------------------------------------------------------------------
# 3 + 4: reference integrity (§3)
# ---------------------------------------------------------------------------


def _check_valid_block_references(
    scenario: Scenario, events: list[ScheduleEvent]
) -> VerificationCheck:
    known = {b.block_id for b in scenario.blocks}
    unknown = sorted(
        {
            e.block_id or ""
            for e in events
            if e.block_id is not None and e.block_id not in known
        }
    )
    if not unknown:
        return _pass("valid_block_references", "3", "All event block ids exist in the scenario.")
    return _fail(
        "valid_block_references",
        "3",
        f"Unknown block ids: {', '.join(unknown)}",
        block_ids=unknown,
        periods=sorted({e.period for e in events if e.block_id in unknown}),
        expected="every event references a block defined in the scenario",
        actual=f"unknown block ids referenced: {', '.join(unknown)}",
        explanation=(
            f"The schedule references blocks that do not exist in the scenario: "
            f"{', '.join(unknown)}."
        ),
    )


def _check_valid_configuration_references(
    scenario: Scenario, events: list[ScheduleEvent]
) -> VerificationCheck:
    problems: list[str] = []
    block_ids: set[str] = set()
    periods: set[int] = set()
    for event in events:
        if event.block_id is None:
            continue
        block = next((b for b in scenario.blocks if b.block_id == event.block_id), None)
        if block is None:
            continue  # reported by valid_block_references
        if event.configuration_id is None:
            problems.append(f"event for block {event.block_id} has no configuration_id")
            block_ids.add(event.block_id)
            periods.add(event.period)
            continue
        if event.configuration_id not in {c.configuration_id for c in block.configurations}:
            problems.append(
                f"configuration '{event.configuration_id}' is not defined for block {event.block_id}"
            )
            block_ids.add(event.block_id)
            periods.add(event.period)
    if not problems:
        return _pass(
            "valid_configuration_references",
            "3",
            "All event configuration ids belong to their block.",
        )
    return _fail(
        "valid_configuration_references",
        "3",
        "; ".join(problems),
        block_ids=sorted(block_ids),
        periods=sorted(periods),
        expected="every event references a configuration defined on its block",
        actual="; ".join(problems),
        explanation=f"The schedule references unknown configurations: {'; '.join(problems)}.",
    )


def _check_scenario_land_eligibility(scenario: Scenario, events: list[ScheduleEvent]) -> VerificationCheck:
    statuses = {block.block_id: block.land_status for block in scenario.blocks}
    blocked = [
        event for event in _events_of_type(events, ScheduleEventType.CONSTRUCTION_START)
        if event.block_id in statuses and statuses[event.block_id] != LandStatus.SCENARIO_APPROVED
    ]
    identifier = "scenario_land_eligibility"
    if not blocked:
        return _pass(identifier, "scenario.blocks.land_status", "Every construction start is eligible under the scenario inputs.")
    block_ids = sorted({event.block_id or "" for event in blocked})
    return _fail(
        identifier, "scenario.blocks.land_status", "Construction starts on land unavailable under the scenario inputs.",
        block_ids=block_ids, periods=sorted({event.period for event in blocked}), expected="scenario_approved",
        actual=", ".join(f"{block_id} ({statuses[block_id].value})" for block_id in block_ids),
    )


def _check_final_rehabilitation_accounting(scenario: Scenario, events: list[ScheduleEvent]) -> VerificationCheck:
    required = {
        category: sum(getattr(block.existing_households, category) for block in scenario.blocks if block.required_redevelopment)
        for category in HOUSING_CATEGORIES
    }
    period = scenario.horizon_periods
    allocated = displaced_by_period(events, period + 1)[period]
    capacity = capacity_by_period(scenario, events, period + 1)[period]
    identifier = "final_rehabilitation_accounting"
    if allocated == required and all(capacity[category] >= required[category] for category in HOUSING_CATEGORIES):
        return _pass(identifier, "4.1 / 4.2", "All required households have compatible capacity at the planning horizon.")
    return _fail(
        identifier, "4.1 / 4.2", "Required households are missing from final compatible housing accounting.",
        periods=[period], expected=str(required), actual=f"Allocated {allocated}. Capacity {capacity}.",
    )


# ---------------------------------------------------------------------------
# 5 + 6: construction sequence, duration, horizon (§3)
# ---------------------------------------------------------------------------


def _check_duration_matches_configuration(
    scenario: Scenario, events: list[ScheduleEvent]
) -> VerificationCheck:
    grouped = _group_by_key(events)
    problems: list[str] = []
    block_ids: set[str] = set()
    periods: set[int] = set()
    for starts in [e for e in events if e.event_type is ScheduleEventType.CONSTRUCTION_START]:
        key = _pair_key(starts)
        cfg = _lookup_config(scenario, starts)
        if cfg is None:
            continue  # unknown references reported elsewhere
        completions = grouped.get(key, {}).get(ScheduleEventType.CONSTRUCTION_COMPLETION, [])
        if not completions:
            continue  # missing completion reported by event_consistency
        completion = completions[0]
        actual_duration = completion.period - starts.period
        if completion.period <= starts.period:
            problems.append(
                f"{key[0]} completes at period {completion.period}, not after its start at {starts.period}"
            )
        elif actual_duration != cfg.duration_periods:
            problems.append(
                f"{key[0]}/{key[1]} spans {actual_duration} periods but configuration "
                f"{key[1]} requires {cfg.duration_periods}"
            )
        else:
            continue
        block_ids.add(starts.block_id or "")
        periods.add(starts.period)
    if not problems:
        return _pass(
            "construction_duration_matches_configuration",
            "3",
            "Every construction span matches its configuration duration.",
        )
    return _fail(
        "construction_duration_matches_configuration",
        "3",
        "; ".join(problems),
        block_ids=sorted(block_ids),
        periods=sorted(periods),
        expected="completion_period == start_period + configuration duration_periods",
        actual="; ".join(problems),
        explanation=f"Construction durations do not match their configurations: {'; '.join(problems)} (§3: completion at start + d).",
    )


def _check_completes_within_horizon(
    scenario: Scenario, events: list[ScheduleEvent]
) -> VerificationCheck:
    horizon = scenario.horizon_periods
    problems: list[str] = []
    block_ids: set[str] = set()
    periods: set[int] = set()
    for event in events:
        if event.event_type is ScheduleEventType.CONSTRUCTION_START and event.period >= horizon:
            problems.append(f"{event.block_id} starts at period {event.period}, outside the horizon (0..{horizon - 1})")
            block_ids.add(event.block_id or "")
            periods.add(event.period)
        elif event.event_type is ScheduleEventType.CONSTRUCTION_COMPLETION and event.period > horizon:
            problems.append(
                f"{event.block_id} completes at period {event.period}, beyond the horizon {horizon}"
            )
            block_ids.add(event.block_id or "")
            periods.add(event.period)
    if not problems:
        return _pass(
            "construction_completes_within_horizon",
            "3",
            f"Every scheduled construction completes within the horizon ({horizon} periods).",
        )
    return _fail(
        "construction_completes_within_horizon",
        "3",
        "; ".join(problems),
        block_ids=sorted(block_ids),
        periods=sorted(periods),
        expected=f"starts in 0..{horizon - 1} and completions <= {horizon}",
        actual="; ".join(problems),
        explanation=(
            f"Construction operations extend beyond the planning horizon: "
            f"{'; '.join(problems)} (§3: tau + d <= T)."
        ),
    )


# ---------------------------------------------------------------------------
# 7 + 8: housing cascade (§4.2) and compatible allocation (§5 step 6)
# ---------------------------------------------------------------------------


def _check_housing_cascade(
    scenario: Scenario, events: list[ScheduleEvent]
) -> VerificationCheck:
    horizon = scenario.horizon_periods
    displaced = displaced_by_period(events, horizon)
    capacity = capacity_by_period(scenario, events, horizon)
    violations: list[tuple[int, str, int, int]] = []
    for t in range(horizon):
        for q in HOUSING_CATEGORIES:
            demand, available = displaced[t][q], capacity[t][q]
            if demand > available:
                violations.append((t, q, demand, available))
    if not violations:
        return _pass(
            "housing_capacity_before_displacement",
            "4.2",
            "Housing capacity covers displaced households in every period and category.",
        )
    # Attribute the violations to blocks whose displacement contributed
    # (all blocks with allocation events up to the violating period).
    worst = max(violations, key=lambda v: (v[2] - v[3]))
    t, q, demand, available = worst
    culprits = sorted(
        {
            e.block_id or ""
            for e in events
            if e.event_type is ScheduleEventType.HOUSING_ALLOCATION and e.period <= t
        }
    )
    details = "; ".join(
        f"period {t}: {demand} {q} displaced vs {available} available"
        for t, q, demand, available in violations
    )
    return _fail(
        "housing_capacity_before_displacement",
        "4.2",
        details,
        block_ids=culprits,
        periods=sorted({t for t, _, _, _ in violations}),
        expected="displaced households <= starter + completed capacity per category",
        actual=details,
        explanation=diag.explain_housing_shortage(t, q, demand, available, culprits),
    )


def _check_compatibility_allocation(
    scenario: Scenario, events: list[ScheduleEvent]
) -> VerificationCheck:
    horizon = scenario.horizon_periods
    displaced = displaced_by_period(events, horizon)
    capacity = capacity_by_period(scenario, events, horizon)
    starts_per_period: dict[int, list[ScheduleEvent]] = {}
    for event in events:
        if event.event_type is ScheduleEventType.CONSTRUCTION_START and 0 <= event.period < horizon:
            starts_per_period.setdefault(event.period, []).append(event)
    allocations_per_period: dict[int, list[ScheduleEvent]] = {}
    for event in events:
        if event.event_type is ScheduleEventType.HOUSING_ALLOCATION and 0 <= event.period < horizon:
            allocations_per_period.setdefault(event.period, []).append(event)

    violations: list[tuple[int, str, int, int]] = []
    for t in range(horizon):
        prior_displaced = displaced[t - 1] if t > 0 else {q: 0 for q in HOUSING_CATEGORIES}
        demand_at_t: dict[str, int] = {q: 0 for q in HOUSING_CATEGORIES}
        for event in allocations_per_period.get(t, []):
            for q, count in (event.housing.as_dict() if event.housing else {}).items():
                demand_at_t[q] += count
        for q in HOUSING_CATEGORIES:
            available_before = capacity[t][q] - prior_displaced[q]
            if demand_at_t[q] > available_before:
                violations.append((t, q, demand_at_t[q], available_before))
    if not violations:
        return _pass(
            "housing_compatibility_allocation",
            "5",
            "Every displacement is allocated compatible vacant housing of the same category.",
        )
    worst = max(violations, key=lambda v: (v[2] - v[3]))
    t, q, demand, available = worst
    culprits = sorted(
        {e.block_id or "" for e in starts_per_period.get(t, [])}
    )
    details = "; ".join(
        f"period {t}: {demand} {q} required vs {available} compatible units"
        for t, q, demand, available in violations
    )
    return _fail(
        "housing_compatibility_allocation",
        "5",
        details,
        block_ids=culprits,
        periods=sorted({t for t, _, _, _ in violations}),
        expected="same-category vacant housing available for every simultaneous start",
        actual=details,
        explanation=diag.explain_compatibility_violation(t, q, demand, available, culprits),
    )


# ---------------------------------------------------------------------------
# 9: temporary accommodation — NOT DEFINED in model v1.0 (never invented)
# ---------------------------------------------------------------------------


def _check_temporary_accommodation(
    scenario: Scenario, events: list[ScheduleEvent]
) -> VerificationCheck:
    return VerificationCheck(
        check_id="temporary_accommodation_capacity",
        constraint_ref="not_defined_in_model_v1.0",
        passed=True,
        severity="info",
        applicability="not_applicable",
        message="No temporary accommodation capacity is defined in mathematical_model.md v1.0",
        expected="team decision defining a temporary accommodation capacity parameter",
        actual="no such constraint exists in the frozen model",
        explanation=MISSING_MODEL_CONVENTIONS["temporary_accommodation_capacity"],
    )


# ---------------------------------------------------------------------------
# 10: crew capacity (§4.3)
# ---------------------------------------------------------------------------


def _check_crew_capacity(
    scenario: Scenario, events: list[ScheduleEvent]
) -> VerificationCheck:
    horizon = scenario.horizon_periods
    capacity = scenario.max_parallel_crews
    active = active_crews_by_period(events, horizon)
    violations = [(t, count) for t, count in enumerate(active) if count > capacity]
    if not violations:
        return _pass(
            "crew_capacity_not_exceeded",
            "4.3",
            f"Active crews never exceed the limit of {capacity} in any period.",
        )
    grouped = _group_by_key(events)
    worst_t, worst_active = max(violations, key=lambda v: v[1])
    culprits = sorted(
        {
            e.block_id or ""
            for e in events
            if e.event_type is ScheduleEventType.CREW_RESERVATION
            and e.period <= worst_t
            and any(
                r.period > worst_t
                for r in grouped.get(_pair_key(e), {}).get(
                    ScheduleEventType.CREW_RELEASE, []
                )
            )
        }
    )
    details = "; ".join(f"period {t}: {count} active" for t, count in violations)
    return _fail(
        "crew_capacity_not_exceeded",
        "4.3",
        details,
        block_ids=culprits,
        periods=[t for t, _ in violations],
        expected=f"active crews <= {capacity} in every period",
        actual=details,
        explanation=diag.explain_crew_violation(worst_t, worst_active, capacity),
    )


# ---------------------------------------------------------------------------
# 11: cash non-negativity (§4.4)
# ---------------------------------------------------------------------------


def _check_cash_nonnegative(
    scenario: Scenario, events: list[ScheduleEvent]
) -> VerificationCheck:
    trajectory = cash_trajectory(scenario, events)
    violations = [(t, k) for t, k in enumerate(trajectory) if k < 0]
    if not violations:
        return _pass(
            "cash_balance_nonnegative",
            "4.4",
            "The cash balance is non-negative in every period (K_t >= 0).",
        )
    worst_t, worst_k = min(violations, key=lambda v: v[1])
    details = "; ".join(f"period {t}: {k:,} INR" for t, k in violations)
    return _fail(
        "cash_balance_nonnegative",
        "4.4",
        details,
        periods=[t for t, _ in violations],
        expected="closing cash balance >= 0 INR in every period",
        actual=details,
        explanation=diag.explain_cash_violation(worst_t, worst_k),
    )


# ---------------------------------------------------------------------------
# 12: revenue receipt timing (§4.4 + §5 step 4)
# ---------------------------------------------------------------------------


def _check_revenue_receipt_timing(
    scenario: Scenario, events: list[ScheduleEvent]
) -> VerificationCheck:
    lag = scenario.finance_policy.sale_revenue_lag_periods
    grouped = _group_by_key(events)
    problems: list[str] = []
    block_ids: set[str] = set()
    periods: set[int] = set()
    worst_early: ScheduleEvent | None = None
    worst_approved: int | None = None
    for credit in _events_of_type(events, ScheduleEventType.SALE_REVENUE_CREDIT):
        key = _pair_key(credit)
        completions = grouped.get(key, {}).get(ScheduleEventType.CONSTRUCTION_COMPLETION, [])
        if not completions:
            continue  # credit without completion reported by event_consistency
        completion = completions[0]
        approved = completion.period + lag
        cfg = _lookup_config(scenario, credit)
        if credit.period != approved:
            problem = (
                f"{key[0]} revenue credited at period {credit.period}, but its "
                f"approved receipt period is {approved}"
            )
            problems.append(problem)
            block_ids.add(key[0] or "")
            periods.add(credit.period)
            if credit.period < approved and (worst_early is None or credit.period < worst_early.period):
                worst_early, worst_approved = credit, approved
        elif cfg is not None and credit.amount_inr != cfg.sale_revenue_inr:
            problem = (
                f"{key[0]} revenue credited as {credit.amount_inr:,} INR, but the "
                f"configuration revenue is {cfg.sale_revenue_inr:,} INR"
            )
            problems.append(problem)
            block_ids.add(key[0] or "")
            periods.add(credit.period)
    if not problems:
        return _pass(
            "revenue_receipt_timing",
            "4.4",
            f"Every revenue credit lands exactly at completion + {lag} period(s).",
        )
    explanation = (
        diag.explain_revenue_timing(
            worst_early.block_id if worst_early else sorted(block_ids)[0] if block_ids else None,
            worst_early.period if worst_early else min(periods),
            worst_approved if worst_approved is not None else min(periods),
        )
        if worst_early is not None
        else "; ".join(problems) + "."
    )
    return _fail(
        "revenue_receipt_timing",
        "4.4",
        "; ".join(problems),
        block_ids=sorted(block_ids),
        periods=sorted(periods),
        expected=f"receipt period = completion_period + {lag}",
        actual="; ".join(problems),
        explanation=explanation,
    )


# ---------------------------------------------------------------------------
# 13: within-period ordering (§5)
# ---------------------------------------------------------------------------


def _check_event_ordering(events: list[ScheduleEvent]) -> VerificationCheck:
    problems: list[str] = []
    periods: set[int] = set()
    by_period: dict[int, list[ScheduleEvent]] = {}
    for event in events:
        by_period.setdefault(event.period, []).append(event)
    for period in sorted(by_period):
        previous_index = 0
        for event in by_period[period]:
            canonical = CANONICAL_EVENT_ORDER.get(event.event_type)
            if canonical is None:
                problems.append(
                    f"period {period}: event type {event.event_type.value} has no §5 step"
                )
                periods.add(period)
                continue
            if event.order_index != canonical:
                problems.append(
                    f"period {period}: {event.event_type.value} has order_index "
                    f"{event.order_index}, expected {canonical}"
                )
                periods.add(period)
            if event.order_index < previous_index:
                problems.append(
                    f"period {period}: events out of §5 order (step "
                    f"{previous_index} followed by step {event.order_index})"
                )
                periods.add(period)
            previous_index = max(previous_index, event.order_index)
    if not problems:
        return _pass(
            "event_ordering_within_period",
            "5",
            "Events follow the §5 step order within every period.",
        )
    return _fail(
        "event_ordering_within_period",
        "5",
        "; ".join(problems),
        periods=sorted(periods),
        expected="steps 1..8 in §5 order within each period",
        actual="; ".join(problems),
        explanation=f"Event ordering within periods violates §5: {'; '.join(problems)}.",
    )


# ---------------------------------------------------------------------------
# 14: pairing + payload consistency (§5)
# ---------------------------------------------------------------------------


def _check_event_consistency(
    scenario: Scenario,
    events: list[ScheduleEvent],
    disruption: CostIncreaseDisruption | None = None,
) -> VerificationCheck:
    grouped = _group_by_key(events)
    problems: list[str] = []
    block_ids: set[str] = set()
    periods: set[int] = set()

    def record(key: tuple[str | None, str | None], event: ScheduleEvent, text: str) -> None:
        problems.append(text)
        if key[0]:
            block_ids.add(key[0])
        periods.add(event.period)

    for key, kinds in sorted(grouped.items(), key=lambda kv: (kv[0][0] or "", kv[0][1] or "")):
        starts = kinds.get(ScheduleEventType.CONSTRUCTION_START, [])
        completions = kinds.get(ScheduleEventType.CONSTRUCTION_COMPLETION, [])
        credits = kinds.get(ScheduleEventType.HOUSING_CAPACITY_CREDIT, [])
        releases = kinds.get(ScheduleEventType.CREW_RELEASE, [])
        revenues = kinds.get(ScheduleEventType.SALE_REVENUE_CREDIT, [])
        allocations = kinds.get(ScheduleEventType.HOUSING_ALLOCATION, [])
        expenditures = kinds.get(ScheduleEventType.EXPENDITURE_DEDUCTION, [])
        reservations = kinds.get(ScheduleEventType.CREW_RESERVATION, [])

        for kind, values in [
            (ScheduleEventType.CONSTRUCTION_START, starts),
            (ScheduleEventType.CONSTRUCTION_COMPLETION, completions),
            (ScheduleEventType.HOUSING_CAPACITY_CREDIT, credits),
            (ScheduleEventType.CREW_RELEASE, releases),
            (ScheduleEventType.SALE_REVENUE_CREDIT, revenues),
            (ScheduleEventType.HOUSING_ALLOCATION, allocations),
            (ScheduleEventType.EXPENDITURE_DEDUCTION, expenditures),
            (ScheduleEventType.CREW_RESERVATION, reservations),
        ]:
            if len(values) > 1:
                record(
                    key,
                    values[0],
                    f"{key[0]} has {len(values)} {kind.value} events (expected at most one)",
                )
        if starts and not completions:
            record(key, starts[0], f"{key[0]} starts construction but never completes")
        if completions and not starts:
            record(key, completions[0], f"{key[0]} completes construction but never started")
        if (credits or releases or revenues) and not completions:
            record(
                key,
                (credits or releases or revenues)[0],
                f"{key[0]} has completion-dependent events without a completion event",
            )
        if (allocations or expenditures or reservations) and not starts:
            record(
                key,
                (allocations or expenditures or reservations)[0],
                f"{key[0]} has start-dependent events without a start event",
            )

        # Payloads must equal scenario values (unknown refs are reported by the
        # reference checks; here we only compare known values).
        block = next((b for b in scenario.blocks if b.block_id == key[0]), None)
        cfg = _lookup_config(scenario, starts[0]) if starts else None
        if cfg is not None:
            expected_cost = expenditure_at(cfg.total_cost_inr, starts[0].period, disruption)
            if expenditures and expenditures[0].amount_inr != expected_cost:
                record(
                    key,
                    expenditures[0],
                    f"{key[0]} expenditure is {expenditures[0].amount_inr} INR but the "
                    f"configured cost for this start is {expected_cost} INR",
                )
            if reservations and reservations[0].crew_count != cfg.crew_requirement:
                record(
                    key,
                    reservations[0],
                    f"{key[0]} reserves {reservations[0].crew_count} crews but the "
                    f"configuration requires {cfg.crew_requirement}",
                )
            if credits and (credits[0].housing is None or credits[0].housing.as_dict() != cfg.rehab_capacity.as_dict()):
                record(
                    key,
                    credits[0],
                    f"{key[0]} capacity credit does not match configuration rehab_capacity",
                )
        if block is not None:
            for allocation in allocations:
                if allocation.housing is None or allocation.housing.as_dict() != block.existing_households.as_dict():
                    record(
                        key,
                        allocation,
                        f"{key[0]} allocation does not match block existing_households",
                    )
    if not problems:
        return _pass(
            "event_consistency",
            "5",
            "Every event is paired, unique per construction, and carries scenario-consistent payloads.",
        )
    return _fail(
        "event_consistency",
        "5",
        "; ".join(problems),
        block_ids=sorted(block_ids),
        periods=sorted(periods),
        expected="one consistent start->completion->credit->receipt chain per scheduled block",
        actual="; ".join(problems),
        explanation=f"The event stream is contradictory or incomplete: {'; '.join(problems)}.",
    )
