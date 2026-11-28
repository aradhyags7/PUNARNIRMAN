"""Step 4 of verification: the independent verifier.

``verify_schedule`` produces the authoritative ``VerificationReport``:

    1. reconstruct the §5 event stream from the raw ScheduleResult,
    2. independently replay it into period states (housing, crews, cash),
    3. run every §4/§5 constraint check on the reconstructed events,
    4. recompute the financial summary from the replayed trajectory,
    5. emit the report whose verdict derives EXCLUSIVELY from the checks.

The optimizer's ``status`` flag is recorded as ``solver_claimed_status`` and
never trusted in either direction; its diagnostics are never consulted.
"""

from __future__ import annotations

from app.schemas import (
    CostIncreaseDisruption,
    FinancialVerificationSummary,
    ScheduleResult,
    Scenario,
    VerificationCheck,
    VerificationReport,
    VerificationVerdict,
    coerce_schedule_result,
    coerce_scenario,
)

from .checks import run_checks, scenario_identity_check
from .event_parser import parse_schedule_result
from .invariants import (
    cash_trajectory,
    min_cash_balance,
    projected_revenue,
    revenue_received_by_period,
    total_expenditure,
)
from .replay import replay_events


def verify_schedule(
    scenario: Scenario | dict,
    schedule_result: ScheduleResult | dict,
    plan_id: str,
    *,
    disruption: CostIncreaseDisruption | None = None,
    previous_schedule: ScheduleResult | dict | None = None,
) -> VerificationReport:
    """Independently verify a proposed schedule and report the outcome.

    ``plan_id`` identifies the plan under verification (the report contract
    requires it; the API layer supplies it at plan-creation time).
    """
    scenario = coerce_scenario(scenario)
    result = coerce_schedule_result(schedule_result)

    if (disruption is None) != (previous_schedule is None):
        raise ValueError("Verification of a replan requires its disruption and original schedule")
    events = parse_schedule_result(scenario, result, disruption=disruption)
    period_states = replay_events(scenario, events, include_terminal=True)

    checks = [scenario_identity_check(scenario, result)]
    if disruption is not None and previous_schedule is not None:
        parent = coerce_schedule_result(previous_schedule)
        before = {
            (item.block_id, item.configuration_id, item.start_period, item.completion_period)
            for item in parent.schedule
            if item.start_period < disruption.effective_period
        }
        proposed = {
            (item.block_id, item.configuration_id, item.start_period, item.completion_period)
            for item in result.schedule
            if item.start_period < disruption.effective_period
        }
        checks.append(VerificationCheck(
            check_id="pre_disruption_commitments_preserved",
            constraint_ref="2",
            passed=(
                parent.scenario_id == scenario.scenario_id
                and disruption.effective_period < scenario.horizon_periods
                and before == proposed
            ),
            block_ids=sorted({item[0] for item in before ^ proposed}),
            message="The replan must preserve the original commitments before the disruption period.",
        ))
    checks.extend(run_checks(scenario, events, disruption=disruption))
    failed = [check for check in checks if not check.passed]
    verdict = (
        VerificationVerdict.REJECTED if failed else VerificationVerdict.ACCEPTED
    )

    return VerificationReport(
        schema_version="1.0",
        plan_id=plan_id,
        scenario_id=scenario.scenario_id,
        verdict=verdict,
        checks=checks,
        discrepancies=[
            check.explanation or check.message or check.check_id for check in failed
        ],
        solver_claimed_status=result.status,
        period_states=period_states,
        financial_summary=build_financial_summary(scenario, events),
    )


def build_financial_summary(
    scenario: Scenario, events: list
) -> FinancialVerificationSummary:
    """Recompute the §4.4 economics from the reconstructed event stream.

    Independent of both the optimizer's economics summary and the finance
    engine: total cost/revenue come straight from the event stream; the cash
    trajectory is K_t = K_0 + Rev_t - Exp_t (§4.4); ``min_cash`` follows the
    approved convention ({K_0} union closing balances).
    """
    horizon = scenario.horizon_periods
    realized = sum(revenue_received_by_period(events, horizon + 1))
    projected = projected_revenue(events)
    trajectory = cash_trajectory(scenario, events, include_terminal=True)
    return FinancialVerificationSummary(
        initial_capital_inr=scenario.initial_capital_inr,
        total_cost_inr=total_expenditure(events),
        total_projected_revenue_inr=projected,
        realized_revenue_within_horizon_inr=realized,
        pending_revenue_after_horizon_inr=projected - realized,
        final_cash_balance_inr=trajectory[-1],
        min_cash_balance_inr=min_cash_balance(scenario, events),
        cash_nonnegative_all_periods=all(k >= 0 for k in trajectory),
    )
