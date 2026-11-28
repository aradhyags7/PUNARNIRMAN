"""Exact state-space branch-and-bound reference solver (Section 14).

Enumerates valid configurations, valid start periods (including idle waiting
when active construction or pending revenue events exist), and parallel
construction subsets under the exact same constraints and event ordering as
the CP-SAT model. Intended for small validation instances.
"""

from __future__ import annotations

import time
from dataclasses import dataclass

from .contracts import (
    HOUSING_CATEGORIES,
    Block,
    BlockConfiguration,
    Scenario,
    ScheduleItem,
    SolverStatus,
    ScheduleResult,
    coerce_scenario,
)
from .extraction import summarize_schedule_economics
from .objectives import (
    CostFn,
    compute_objective_bounds,
    default_cost_fn,
    evaluate_schedule_objective,
    validate_preset,
)


@dataclass(frozen=True)
class _ActiveBuild:
    block_id: str
    configuration_id: str
    start_period: int
    completion_period: int
    crews: int
    rehab_standard: int
    rehab_accessible: int
    rehab_livelihood: int


@dataclass(frozen=True)
class _PendingRevenue:
    realize_period: int
    amount_inr: int


def solve_exhaustive(
    scenario: Scenario,
    preset: str = "balanced",
    cost_fn: CostFn = default_cost_fn,
    max_states: int = 2_000_000,
) -> ScheduleResult:
    """Solve a small scenario exactly via state-space branch-and-bound."""
    start_ns = time.perf_counter_ns()
    sc = coerce_scenario(scenario)
    valid_preset = validate_preset(preset)
    bounds = compute_objective_bounds(sc, preset=valid_preset, cost_fn=cost_fn)

    req_blocks: list[Block] = sorted(
        (b for b in sc.blocks if b.required_redevelopment),
        key=lambda b: b.block_id,
    )
    horizon = sc.horizon_periods
    lag = sc.finance_policy.sale_revenue_lag_periods

    if not req_blocks:
        elapsed_ms = (time.perf_counter_ns() - start_ns) / 1_000_000.0
        res = ScheduleResult(
            scenario_id=sc.scenario_id,
            status=SolverStatus.OPTIMAL,
            preset=valid_preset,
            solver_runtime_ms=elapsed_ms,
            objective_value=0.0,
            best_objective_bound=0.0,
            schedule=[],
        )
        res.set_solver_metadata(
            algorithm="exhaustive_reference",
            states_visited=1,
            **summarize_schedule_economics(sc, []),
        )
        return res

    # Precompute minimum possible remaining objective contribution per block
    min_block_obj: dict[str, int] = {}
    min_block_dur: dict[str, int] = {}
    for b in req_blocks:
        best_c_l = None
        best_d = None
        for cfg in b.configurations:
            max_s = horizon - cfg.duration_periods
            if max_s < 0:
                continue
            d_val = cfg.duration_periods
            best_d = d_val if best_d is None else min(best_d, d_val)
            for t in range(max_s + 1):
                c_val = cost_fn(b, cfg, t)
                obj_part = bounds.cost_coeff(b.block_id, c_val) + bounds.liv_coeff(
                    b.block_id, cfg.livelihood_penalty
                )
                best_c_l = obj_part if best_c_l is None else min(best_c_l, obj_part)
        if best_c_l is None or best_d is None:
            elapsed_ms = (time.perf_counter_ns() - start_ns) / 1_000_000.0
            res = ScheduleResult(
                scenario_id=sc.scenario_id,
                status=SolverStatus.INFEASIBLE,
                preset=valid_preset,
                solver_runtime_ms=elapsed_ms,
                schedule=[],
                diagnostics={"reason": f"Block {b.block_id} has no configuration fitting horizon {horizon}"},
            )
            res.set_solver_metadata(algorithm="exhaustive_reference", states_visited=0)
            return res
        min_block_obj[b.block_id] = best_c_l
        min_block_dur[b.block_id] = best_d

    best_obj: int | None = None
    best_items: list[ScheduleItem] | None = None
    states_visited = 0
    aborted = False

    n_req = len(req_blocks)
    dur_coeff = bounds.dur_coeff()

    def search(
        t: int,
        started_mask: int,
        vacant_std: int,
        vacant_acc: int,
        vacant_liv: int,
        cash: int,
        active: tuple[_ActiveBuild, ...],
        pending_revs: tuple[_PendingRevenue, ...],
        partial_obj_cl: int,
        partial_makespan: int,
        chosen: list[ScheduleItem],
    ) -> None:
        nonlocal best_obj, best_items, states_visited, aborted
        if aborted:
            return
        states_visited += 1
        if states_visited > max_states:
            aborted = True
            return

        # Step 1-3: Complete projects finishing at period t
        next_active_list: list[_ActiveBuild] = []
        v_std, v_acc, v_liv = vacant_std, vacant_acc, vacant_liv
        crews_used = 0
        for ab in active:
            if ab.completion_period == t:
                v_std += ab.rehab_standard
                v_acc += ab.rehab_accessible
                v_liv += ab.rehab_livelihood
            else:
                next_active_list.append(ab)
                crews_used += ab.crews

        # Step 4: Credit revenues due at period t
        cur_cash = cash
        next_revs_list: list[_PendingRevenue] = []
        for rev in pending_revs:
            if rev.realize_period == t:
                cur_cash += rev.amount_inr
            else:
                next_revs_list.append(rev)

        # Check completion of all required blocks
        if started_mask == (1 << n_req) - 1:
            total_obj = partial_obj_cl + dur_coeff * (
                max(partial_makespan, bounds.dur_min) - bounds.dur_min
            )
            if best_obj is None or total_obj < best_obj:
                best_obj = total_obj
                best_items = sorted(
                    chosen,
                    key=lambda item: (item.start_period, item.block_id, item.configuration_id),
                )
            return

        if t >= horizon:
            return

        # Lower-bound pruning
        rem_min_cl = 0
        rem_min_end = partial_makespan
        for idx in range(n_req):
            if not (started_mask & (1 << idx)):
                bid = req_blocks[idx].block_id
                rem_min_cl += min_block_obj[bid]
                rem_min_end = max(rem_min_end, t + min_block_dur[bid])

        if rem_min_end > horizon:
            return
        lb_obj = partial_obj_cl + rem_min_cl + dur_coeff * (
            max(rem_min_end, bounds.dur_min) - bounds.dur_min
        )
        if best_obj is not None and lb_obj >= best_obj:
            return

        crews_avail = sc.max_parallel_crews - crews_used

        # Enumerate valid subsets of unstarted blocks to start simultaneously at t
        unstarted_indices = [idx for idx in range(n_req) if not (started_mask & (1 << idx))]

        def enum_starts(
            pos: int,
            cur_mask: int,
            r_std: int,
            r_acc: int,
            r_liv: int,
            r_cash: int,
            r_crews: int,
            added_active: list[_ActiveBuild],
            added_revs: list[_PendingRevenue],
            added_cl: int,
            added_makespan: int,
            added_items: list[ScheduleItem],
        ) -> None:
            if aborted:
                return
            if pos == len(unstarted_indices):
                # Do not take empty start subset if nothing is active or pending
                # (waiting with unchanged resources only shifts schedule later).
                all_active = tuple(next_active_list + added_active)
                all_revs = tuple(next_revs_list + added_revs)
                if not added_items and not all_active and not all_revs and cost_fn is default_cost_fn:
                    return
                if not added_items:
                    # Also skip waiting if remaining blocks could not even finish by horizon
                    for idx in unstarted_indices:
                        if t + 1 + min_block_dur[req_blocks[idx].block_id] > horizon:
                            return
                chosen.extend(added_items)
                search(
                    t + 1,
                    cur_mask,
                    r_std,
                    r_acc,
                    r_liv,
                    r_cash,
                    all_active,
                    all_revs,
                    added_cl,
                    added_makespan,
                    chosen,
                )
                for _ in added_items:
                    chosen.pop()
                return

            idx = unstarted_indices[pos]
            block = req_blocks[idx]

            # Option A: try each valid configuration for block at period t
            for cfg in block.configurations:
                if t + cfg.duration_periods > horizon:
                    continue
                if cfg.crew_requirement > r_crews:
                    continue
                if (
                    block.existing_households.standard > r_std
                    or block.existing_households.accessible > r_acc
                    or block.existing_households.livelihood > r_liv
                ):
                    continue
                c_val = cost_fn(block, cfg, t)
                if c_val > r_cash:
                    continue

                comp_t = t + cfg.duration_periods
                new_ab = _ActiveBuild(
                    block_id=block.block_id,
                    configuration_id=cfg.configuration_id,
                    start_period=t,
                    completion_period=comp_t,
                    crews=cfg.crew_requirement,
                    rehab_standard=cfg.rehab_capacity.standard,
                    rehab_accessible=cfg.rehab_capacity.accessible,
                    rehab_livelihood=cfg.rehab_capacity.livelihood,
                )
                added_active.append(new_ab)
                added_rev_flag = False
                if cfg.sale_revenue_inr > 0 and comp_t + lag < horizon:
                    added_revs.append(_PendingRevenue(comp_t + lag, cfg.sale_revenue_inr))
                    added_rev_flag = True
                added_items.append(
                    ScheduleItem(
                        block_id=block.block_id,
                        configuration_id=cfg.configuration_id,
                        start_period=t,
                        completion_period=comp_t,
                    )
                )
                delta_cl = bounds.cost_coeff(block.block_id, c_val) + bounds.liv_coeff(
                    block.block_id, cfg.livelihood_penalty
                )
                enum_starts(
                    pos + 1,
                    cur_mask | (1 << idx),
                    r_std - block.existing_households.standard,
                    r_acc - block.existing_households.accessible,
                    r_liv - block.existing_households.livelihood,
                    r_cash - c_val,
                    r_crews - cfg.crew_requirement,
                    added_active,
                    added_revs,
                    added_cl + delta_cl,
                    max(added_makespan, comp_t),
                    added_items,
                )
                added_items.pop()
                if added_rev_flag:
                    added_revs.pop()
                added_active.pop()

            # Option B: do not start this block at period t
            enum_starts(
                pos + 1,
                cur_mask,
                r_std,
                r_acc,
                r_liv,
                r_cash,
                r_crews,
                added_active,
                added_revs,
                added_cl,
                added_makespan,
                added_items,
            )

        enum_starts(
            0,
            started_mask,
            v_std,
            v_acc,
            v_liv,
            cur_cash,
            crews_avail,
            [],
            [],
            partial_obj_cl,
            partial_makespan,
            [],
        )

    search(
        0,
        0,
        sc.starter_housing.standard,
        sc.starter_housing.accessible,
        sc.starter_housing.livelihood,
        sc.initial_capital_inr,
        (),
        (),
        0,
        bounds.dur_min,
        [],
    )

    elapsed_ms = (time.perf_counter_ns() - start_ns) / 1_000_000.0
    if aborted:
        status = SolverStatus.FEASIBLE if best_items is not None else SolverStatus.UNKNOWN
        econ = summarize_schedule_economics(sc, best_items, cost_fn=cost_fn) if best_items is not None else {}
        res = ScheduleResult(
            scenario_id=sc.scenario_id,
            status=status,
            preset=valid_preset,
            solver_runtime_ms=elapsed_ms,
            objective_value=float(best_obj) if best_obj is not None else None,
            best_objective_bound=None,
            schedule=best_items or [],
            diagnostics={"reason": f"Exhaustive search reached state limit ({max_states})"},
        )
        res.set_solver_metadata(algorithm="exhaustive_reference", states_visited=states_visited, **econ)
        return res

    if best_items is None:
        res = ScheduleResult(
            scenario_id=sc.scenario_id,
            status=SolverStatus.INFEASIBLE,
            preset=valid_preset,
            solver_runtime_ms=elapsed_ms,
            schedule=[],
        )
        res.set_solver_metadata(algorithm="exhaustive_reference", states_visited=states_visited)
        return res

    exact_obj = evaluate_schedule_objective(sc, best_items, bounds, cost_fn=cost_fn)
    econ = summarize_schedule_economics(sc, best_items, cost_fn=cost_fn)
    res = ScheduleResult(
        scenario_id=sc.scenario_id,
        status=SolverStatus.OPTIMAL,
        preset=valid_preset,
        solver_runtime_ms=elapsed_ms,
        objective_value=float(exact_obj),
        best_objective_bound=float(exact_obj),
        schedule=best_items,
    )
    res.set_solver_metadata(
        algorithm="exhaustive_reference",
        states_visited=states_visited,
        **econ,
    )
    return res
