"""Deterministic objective normalization and integer-scaled scoring.

Implements Section 11.9 of the Master Engineering Specification V3.0.
Uses identical integer bounds and scaling across CP-SAT, exhaustive
search, and greedy baselines so objective values are strictly comparable.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable

from .contracts import (
    PRESET_WEIGHTS,
    Block,
    BlockConfiguration,
    PresetName,
    Scenario,
    ScheduleItem,
)

# Scale factor per normalized component (0..100_000).
OBJECTIVE_SCALE: int = 100_000

CostFn = Callable[[Block, BlockConfiguration, int], int]


def default_cost_fn(_block: Block, cfg: BlockConfiguration, _start_period: int) -> int:
    return cfg.total_cost_inr


def _round_ratio(numerator: int, denominator: int) -> int:
    """Round an exact ratio to the nearest integer, with ties to even."""
    quotient, remainder = divmod(numerator, denominator)
    if 2 * remainder > denominator or (2 * remainder == denominator and quotient % 2):
        return quotient + 1
    return quotient


@dataclass(frozen=True)
class ObjectiveBounds:
    preset: PresetName
    w_cost: int
    w_dur: int
    w_liv: int
    cost_min: int
    cost_max: int
    dur_min: int
    dur_max: int
    liv_min: int
    liv_max: int
    block_cost_min: dict[str, int]
    block_liv_min: dict[str, int]
    scale: int = OBJECTIVE_SCALE

    @property
    def delta_cost(self) -> int:
        return self.cost_max - self.cost_min

    @property
    def delta_dur(self) -> int:
        return self.dur_max - self.dur_min

    @property
    def delta_liv(self) -> int:
        return self.liv_max - self.liv_min

    def cost_coeff(self, block_id: str, cost_inr: int) -> int:
        if self.delta_cost <= 0:
            return 0
        excess = cost_inr - self.block_cost_min[block_id]
        return _round_ratio(self.w_cost * self.scale * excess, self.delta_cost)

    def liv_coeff(self, block_id: str, livelihood_penalty: int) -> int:
        if self.delta_liv <= 0:
            return 0
        excess = livelihood_penalty - self.block_liv_min[block_id]
        return _round_ratio(self.w_liv * self.scale * excess, self.delta_liv)

    def dur_coeff(self) -> int:
        if self.delta_dur <= 0:
            return 0
        return _round_ratio(self.w_dur * self.scale, self.delta_dur)


def validate_preset(preset: str) -> PresetName:
    if preset not in PRESET_WEIGHTS:
        raise ValueError(f"Unsupported preset '{preset}'. Expected one of {tuple(PRESET_WEIGHTS)}")
    return preset  # type: ignore[return-value]


def compute_objective_bounds(
    scenario: Scenario,
    preset: str,
    cost_fn: CostFn = default_cost_fn,
    fixed_starts: dict[str, tuple[str, int]] | None = None,
    min_unfixed_start_period: int = 0,
) -> ObjectiveBounds:
    """Compute deterministic scenario-level normalization bounds.

    When `fixed_starts` is supplied (e.g. during adaptive replanning),
    bounds for frozen blocks reflect their fixed choice, while unfixed
    blocks use their valid remaining options starting at `min_unfixed_start_period`
    so bounds remain tight and comparable within that planning context.
    """
    valid_preset = validate_preset(preset)
    w_cost, w_dur, w_liv = PRESET_WEIGHTS[valid_preset]
    fixed = fixed_starts or {}

    req_blocks = [b for b in scenario.blocks if b.required_redevelopment]
    if not req_blocks:
        return ObjectiveBounds(
            preset=valid_preset,
            w_cost=w_cost,
            w_dur=w_dur,
            w_liv=w_liv,
            cost_min=0,
            cost_max=0,
            dur_min=0,
            dur_max=0,
            liv_min=0,
            liv_max=0,
            block_cost_min={},
            block_liv_min={},
        )

    cost_min_total = 0
    cost_max_total = 0
    liv_min_total = 0
    liv_max_total = 0
    dur_min_total = 0
    block_cost_min: dict[str, int] = {}
    block_liv_min: dict[str, int] = {}

    horizon = scenario.horizon_periods
    for block in req_blocks:
        if block.block_id in fixed:
            cfg_id, start_t = fixed[block.block_id]
            cfg = next(c for c in block.configurations if c.configuration_id == cfg_id)
            c_val = cost_fn(block, cfg, start_t)
            c_min = c_max = c_val
            l_min = l_max = cfg.livelihood_penalty
            d_min = start_t + cfg.duration_periods
        else:
            c_vals: list[int] = []
            l_vals: list[int] = []
            d_vals: list[int] = []
            for cfg in block.configurations:
                max_start = horizon - cfg.duration_periods
                if max_start < min_unfixed_start_period:
                    continue
                l_vals.append(cfg.livelihood_penalty)
                d_vals.append(min_unfixed_start_period + cfg.duration_periods)
                for t in range(min_unfixed_start_period, max_start + 1):
                    c_vals.append(cost_fn(block, cfg, t))
            if not c_vals:
                # Fallback if all configurations exceed horizon; model will be infeasible.
                c_vals = [cost_fn(block, cfg, min_unfixed_start_period) for cfg in block.configurations]
                l_vals = [cfg.livelihood_penalty for cfg in block.configurations]
                d_vals = [min_unfixed_start_period + cfg.duration_periods for cfg in block.configurations]
            c_min, c_max = min(c_vals), max(c_vals)
            l_min, l_max = min(l_vals), max(l_vals)
            d_min = min(d_vals)

        block_cost_min[block.block_id] = c_min
        block_liv_min[block.block_id] = l_min
        cost_min_total += c_min
        cost_max_total += c_max
        liv_min_total += l_min
        liv_max_total += l_max
        dur_min_total = max(dur_min_total, d_min)

    dur_max_total = max(horizon, dur_min_total)
    return ObjectiveBounds(
        preset=valid_preset,
        w_cost=w_cost,
        w_dur=w_dur,
        w_liv=w_liv,
        cost_min=cost_min_total,
        cost_max=cost_max_total,
        dur_min=dur_min_total,
        dur_max=dur_max_total,
        liv_min=liv_min_total,
        liv_max=liv_max_total,
        block_cost_min=block_cost_min,
        block_liv_min=block_liv_min,
    )


def evaluate_schedule_objective(
    scenario: Scenario,
    schedule: list[ScheduleItem],
    bounds: ObjectiveBounds,
    cost_fn: CostFn = default_cost_fn,
) -> int:
    """Evaluate the exact integer-scaled objective for a schedule."""
    if not schedule:
        return 0

    block_map = {b.block_id: b for b in scenario.blocks}
    total = 0
    makespan = bounds.dur_min
    for item in schedule:
        block = block_map[item.block_id]
        cfg = next(c for c in block.configurations if c.configuration_id == item.configuration_id)
        c_val = cost_fn(block, cfg, item.start_period)
        total += bounds.cost_coeff(block.block_id, c_val)
        total += bounds.liv_coeff(block.block_id, cfg.livelihood_penalty)
        if item.completion_period > makespan:
            makespan = item.completion_period

    total += bounds.dur_coeff() * (makespan - bounds.dur_min)
    return int(total)
