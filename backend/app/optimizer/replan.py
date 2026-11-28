"""Adaptive cost-shock replanning (Section 16)."""

from __future__ import annotations

from .contracts import (
    Block,
    BlockConfiguration,
    ReplanRequest,
    Scenario,
    ScheduleResult,
    SolverStatus,
    coerce_replan_request,
    coerce_scenario,
    coerce_schedule_result,
)
from .solver import solve


def apply_basis_points_increase(cost_inr: int, increase_basis_points: int) -> int:
    """Increase upfront cost by basis points, rounding upward to whole rupees.

    Example: 2500 bps (+25%) -> ceil(cost * 12500 / 10000).
    """
    if increase_basis_points == 0:
        return cost_inr
    numerator = cost_inr * (10_000 + increase_basis_points)
    return (numerator + 9_999) // 10_000


def replan(
    scenario: Scenario,
    previous_schedule: ScheduleResult,
    request: ReplanRequest,
    time_limit_seconds: float = 10.0,
    *,
    num_search_workers: int = 2,
    random_seed: int = 42,
    enforce_public_bounds: bool = False,
) -> ScheduleResult:
    """Re-solve a verified base schedule after one cost shock.

    The caller supplies the independently verified parent and its scenario snapshot.
    Starts before the shock keep their original timings, configuration and cost.
    """
    sc = coerce_scenario(scenario)
    prev = coerce_schedule_result(previous_schedule)
    req = coerce_replan_request(request)

    if prev.status not in (SolverStatus.OPTIMAL, SolverStatus.FEASIBLE):
        raise ValueError(
            f"Cannot replan from previous schedule with non-feasible status '{prev.status.value}'"
        )
    if prev.scenario_id != sc.scenario_id:
        raise ValueError("Previous schedule scenario_id must match the supplied scenario")
    if "parent_plan_id" in prev.solver_metadata:
        raise ValueError("Cost-shock replanning requires an original plan")

    effective_period = req.disruption.effective_period
    increase_bps = req.disruption.increase_basis_points

    if effective_period >= sc.horizon_periods:
        raise ValueError(
            f"effective_period ({effective_period}) must be < horizon_periods ({sc.horizon_periods})"
        )

    block_map = {b.block_id: b for b in sc.blocks if b.required_redevelopment}
    seen_blocks: set[str] = set()
    fixed_starts: dict[str, tuple[str, int]] = {}
    for item in prev.schedule:
        if item.block_id not in block_map:
            raise ValueError(f"Previous schedule includes non-required or unknown block '{item.block_id}'")
        if item.block_id in seen_blocks:
            raise ValueError(f"Previous schedule includes duplicate block '{item.block_id}'")
        seen_blocks.add(item.block_id)
        block = block_map[item.block_id]
        cfg = next(
            (c for c in block.configurations if c.configuration_id == item.configuration_id),
            None,
        )
        if cfg is None:
            raise ValueError(
                f"Previous schedule references unknown configuration '{item.block_id}/{item.configuration_id}'"
            )
        if item.completion_period != item.start_period + cfg.duration_periods:
            raise ValueError(
                f"Previous schedule completion_period for '{item.block_id}' disagrees with duration"
            )
        if not (0 <= item.start_period < sc.horizon_periods and item.completion_period <= sc.horizon_periods):
            raise ValueError(f"Previous schedule takes block '{item.block_id}' outside the planning horizon")
        if item.start_period < effective_period:
            fixed_starts[item.block_id] = (item.configuration_id, item.start_period)

    missing_blocks = sorted(block_map.keys() - seen_blocks)
    if missing_blocks:
        raise ValueError(f"Previous schedule is missing required blocks {missing_blocks}")

    def shocked_cost_fn(_block: Block, cfg: BlockConfiguration, start_period: int) -> int:
        if start_period < effective_period:
            return cfg.total_cost_inr
        return apply_basis_points_increase(cfg.total_cost_inr, increase_bps)

    result = solve(
        scenario=sc,
        preset=req.preset,
        time_limit_seconds=time_limit_seconds,
        num_search_workers=num_search_workers,
        random_seed=random_seed,
        enforce_public_bounds=enforce_public_bounds,
        cost_fn=shocked_cost_fn,
        fixed_starts=fixed_starts,
        min_unfixed_start_period=effective_period,
    )

    result.set_solver_metadata(
        parent_plan_id=req.plan_id,
        effective_period=effective_period,
        increase_basis_points=increase_bps,
        frozen_blocks=sorted(fixed_starts),
    )
    return result
