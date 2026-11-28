"""Deterministic greedy baseline schedulers (Section 15.1).

Strategies:
- B1 / smallest_occupied_first
- B2 / largest_net_capacity_first
- B3 / lowest_cost_first
- B4 / earliest_completion_first
"""

from __future__ import annotations

import time
from dataclasses import dataclass

from .contracts import (
    Block,
    BlockConfiguration,
    PresetName,
    Scenario,
    ScheduleItem,
    ScheduleResult,
    SolverStatus,
    coerce_scenario,
)
from .extraction import summarize_schedule_economics
from .objectives import compute_objective_bounds, evaluate_schedule_objective, validate_preset

BASELINE_ALIASES: dict[str, str] = {
    "B1": "smallest_occupied_first",
    "smallest_occupied_first": "smallest_occupied_first",
    "B2": "largest_net_capacity_first",
    "largest_net_capacity_first": "largest_net_capacity_first",
    "B3": "lowest_cost_first",
    "lowest_cost_first": "lowest_cost_first",
    "B4": "earliest_completion_first",
    "earliest_completion_first": "earliest_completion_first",
}


@dataclass
class _RunningBuild:
    block_id: str
    configuration_id: str
    start_period: int
    completion_period: int
    crews: int
    rehab_std: int
    rehab_acc: int
    rehab_liv: int


def _normalize_strategy(strategy: str) -> str:
    if strategy not in BASELINE_ALIASES:
        raise ValueError(
            f"Unknown baseline strategy '{strategy}'. Expected one of {sorted(BASELINE_ALIASES)}"
        )
    return BASELINE_ALIASES[strategy]


def _candidate_sort_key(
    strategy_name: str, block: Block, cfg: BlockConfiguration, period: int
) -> tuple:
    if strategy_name == "smallest_occupied_first":
        return (
            block.existing_households.total(),
            block.block_id,
            cfg.duration_periods,
            cfg.total_cost_inr,
            cfg.configuration_id,
        )
    if strategy_name == "largest_net_capacity_first":
        net_gain = cfg.rehab_capacity.total() - block.existing_households.total()
        return (
            -net_gain,
            block.block_id,
            cfg.total_cost_inr,
            cfg.duration_periods,
            cfg.configuration_id,
        )
    if strategy_name == "lowest_cost_first":
        return (
            cfg.total_cost_inr,
            cfg.duration_periods,
            block.block_id,
            cfg.configuration_id,
        )
    # earliest_completion_first
    return (
        period + cfg.duration_periods,
        cfg.total_cost_inr,
        block.block_id,
        cfg.configuration_id,
    )


def run_baseline(
    scenario: Scenario,
    strategy: str,
    preset: PresetName = "balanced",
) -> ScheduleResult:
    """Execute a deterministic priority heuristic on the given Scenario."""
    start_ns = time.perf_counter_ns()
    sc = coerce_scenario(scenario)
    canonical_strategy = _normalize_strategy(strategy)
    valid_preset = validate_preset(preset)
    bounds = compute_objective_bounds(sc, preset=valid_preset)

    req_blocks = {b.block_id: b for b in sc.blocks if b.required_redevelopment}
    horizon = sc.horizon_periods
    lag = sc.finance_policy.sale_revenue_lag_periods

    if not req_blocks:
        elapsed_ms = (time.perf_counter_ns() - start_ns) / 1_000_000.0
        res = ScheduleResult(
            scenario_id=sc.scenario_id,
            status=SolverStatus.FEASIBLE,
            preset=valid_preset,
            solver_runtime_ms=elapsed_ms,
            objective_value=0.0,
            schedule=[],
        )
        res.set_solver_metadata(
            algorithm=canonical_strategy,
            heuristic_deadlock=False,
            **summarize_schedule_economics(sc, []),
        )
        return res

    vacant_std = sc.starter_housing.standard
    vacant_acc = sc.starter_housing.accessible
    vacant_liv = sc.starter_housing.livelihood
    cash = sc.initial_capital_inr
    crews_avail = sc.max_parallel_crews

    active: list[_RunningBuild] = []
    pending_revs: list[tuple[int, int]] = []  # (realize_period, amount_inr)
    started: set[str] = set()
    schedule: list[ScheduleItem] = []

    deadlock_reason: str | None = None

    for t in range(horizon):
        # 1-3: Complete construction finishing at t
        still_active: list[_RunningBuild] = []
        for ab in active:
            if ab.completion_period == t:
                crews_avail += ab.crews
                vacant_std += ab.rehab_std
                vacant_acc += ab.rehab_acc
                vacant_liv += ab.rehab_liv
            else:
                still_active.append(ab)
        active = still_active

        # 4: Credit revenues due at t
        still_pending: list[tuple[int, int]] = []
        for r_t, amt in pending_revs:
            if r_t == t:
                cash += amt
            else:
                still_pending.append((r_t, amt))
        pending_revs = still_pending

        # 5-8: Greedily select feasible starts at t in deterministic priority order
        while len(started) < len(req_blocks):
            candidates: list[tuple[tuple, Block, BlockConfiguration]] = []
            for bid, block in req_blocks.items():
                if bid in started:
                    continue
                for cfg in block.configurations:
                    if t + cfg.duration_periods > horizon:
                        continue
                    candidates.append((_candidate_sort_key(canonical_strategy, block, cfg, t), block, cfg))

            candidates.sort(key=lambda entry: entry[0])
            picked = None
            for _, block, cfg in candidates:
                if cfg.crew_requirement > crews_avail:
                    continue
                if cfg.total_cost_inr > cash:
                    continue
                if (
                    block.existing_households.standard > vacant_std
                    or block.existing_households.accessible > vacant_acc
                    or block.existing_households.livelihood > vacant_liv
                ):
                    continue
                picked = (block, cfg)
                break

            if picked is None:
                break

            block, cfg = picked
            comp_t = t + cfg.duration_periods
            started.add(block.block_id)
            vacant_std -= block.existing_households.standard
            vacant_acc -= block.existing_households.accessible
            vacant_liv -= block.existing_households.livelihood
            cash -= cfg.total_cost_inr
            crews_avail -= cfg.crew_requirement
            active.append(
                _RunningBuild(
                    block_id=block.block_id,
                    configuration_id=cfg.configuration_id,
                    start_period=t,
                    completion_period=comp_t,
                    crews=cfg.crew_requirement,
                    rehab_std=cfg.rehab_capacity.standard,
                    rehab_acc=cfg.rehab_capacity.accessible,
                    rehab_liv=cfg.rehab_capacity.livelihood,
                )
            )
            if cfg.sale_revenue_inr > 0:
                pending_revs.append((comp_t + lag, cfg.sale_revenue_inr))
            schedule.append(
                ScheduleItem(
                    block_id=block.block_id,
                    configuration_id=cfg.configuration_id,
                    start_period=t,
                    completion_period=comp_t,
                )
            )

        if len(started) == len(req_blocks):
            break

        # Check whether any future completion or revenue event exists to unlock progress
        has_future_event = bool(active) or any(r_t > t and r_t < horizon for r_t, _ in pending_revs)
        if not has_future_event:
            remaining = sorted(set(req_blocks) - started)
            deadlock_reason = (
                f"HEURISTIC_DEADLOCK at period {t}: remaining blocks {remaining} cannot start "
                f"under vacant_housing=({vacant_std},{vacant_acc},{vacant_liv}), "
                f"cash={cash}, crews={crews_avail}, and no scheduled completions or revenues remain"
            )
            break

    elapsed_ms = (time.perf_counter_ns() - start_ns) / 1_000_000.0
    if len(started) < len(req_blocks):
        failure_code = "HEURISTIC_DEADLOCK"
        if deadlock_reason is None:
            failure_code = "HORIZON_EXHAUSTED"
            remaining = sorted(set(req_blocks) - started)
            deadlock_reason = (
                f"HORIZON_EXHAUSTED: remaining blocks {remaining} could not finish within "
                f"horizon_periods={horizon}"
            )
        res = ScheduleResult(
            scenario_id=sc.scenario_id,
            status=SolverStatus.UNKNOWN,
            preset=valid_preset,
            solver_runtime_ms=elapsed_ms,
            schedule=[],
            diagnostics={
                "strategy": canonical_strategy,
                "failure_code": failure_code,
                "failure_reason": deadlock_reason,
                "heuristic_deadlock": True,
            },
        )
        res.set_solver_metadata(
            algorithm=canonical_strategy,
            heuristic_deadlock=True,
            failure_code=failure_code,
            failure_reason=deadlock_reason,
        )
        return res

    schedule.sort(key=lambda item: (item.start_period, item.block_id, item.configuration_id))
    obj_val = evaluate_schedule_objective(sc, schedule, bounds)
    econ = summarize_schedule_economics(sc, schedule)
    res = ScheduleResult(
        scenario_id=sc.scenario_id,
        status=SolverStatus.FEASIBLE,
        preset=valid_preset,
        solver_runtime_ms=elapsed_ms,
        objective_value=float(obj_val),
        best_objective_bound=None,
        schedule=schedule,
    )
    res.set_solver_metadata(
        algorithm=canonical_strategy,
        heuristic_deadlock=False,
        **econ,
    )
    return res
