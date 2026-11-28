"""CP-SAT optimization model assembly and numeric domain validation."""

from __future__ import annotations

from dataclasses import dataclass

from ortools.sat.python import cp_model

from .constraints import (
    VarKey,
    add_crew_constraints,
    add_financial_constraints,
    add_housing_cascade_constraints,
    add_makespan_constraints,
    add_required_construction_constraints,
    create_start_variables,
)
from .contracts import (
    MAX_CONFIGS_PER_BLOCK,
    MAX_HORIZON_PERIODS,
    MAX_REDEVELOPMENT_BLOCKS,
    Block,
    BlockConfiguration,
    Scenario,
)
from .objectives import (
    CostFn,
    ObjectiveBounds,
    compute_objective_bounds,
    default_cost_fn,
)

# Conservative coefficient limit to prevent 64-bit integer overflow inside CP-SAT
MAX_SAFE_INT64_COEFFICIENT = 10**15


@dataclass
class BuiltCpSatModel:
    cp_model: cp_model.CpModel
    variables: dict[VarKey, cp_model.IntVar]
    req_blocks: dict[str, Block]
    cfg_map: dict[tuple[str, str], BlockConfiguration]
    makespan_var: cp_model.IntVar
    bounds: ObjectiveBounds
    cost_fn: CostFn
    structurally_feasible: bool


def validate_model_domains(
    scenario: Scenario,
    enforce_public_bounds: bool = False,
    cost_fn: CostFn = default_cost_fn,
) -> None:
    """Validate numeric domains and optional public protective bounds before modeling."""
    if enforce_public_bounds:
        req_count = sum(1 for b in scenario.blocks if b.required_redevelopment)
        if req_count > MAX_REDEVELOPMENT_BLOCKS:
            raise ValueError(
                f"Required block count {req_count} exceeds public bound {MAX_REDEVELOPMENT_BLOCKS}"
            )
        if scenario.horizon_periods > MAX_HORIZON_PERIODS:
            raise ValueError(
                f"Planning horizon {scenario.horizon_periods} exceeds public bound {MAX_HORIZON_PERIODS}"
            )
        for b in scenario.blocks:
            if len(b.configurations) > MAX_CONFIGS_PER_BLOCK:
                raise ValueError(
                    f"Block {b.block_id} has {len(b.configurations)} configurations, exceeding {MAX_CONFIGS_PER_BLOCK}"
                )

    if scenario.initial_capital_inr > MAX_SAFE_INT64_COEFFICIENT:
        raise ValueError("initial_capital_inr exceeds safe CP-SAT integer bound")

    if scenario.max_parallel_crews > MAX_SAFE_INT64_COEFFICIENT:
        raise ValueError("max_parallel_crews exceeds safe CP-SAT integer bound")
    if max(scenario.starter_housing.as_dict().values()) > MAX_SAFE_INT64_COEFFICIENT:
        raise ValueError("starter_housing exceeds safe CP-SAT integer bound")

    for block in scenario.blocks:
        if not block.required_redevelopment:
            continue
        if max(block.existing_households.as_dict().values()) > MAX_SAFE_INT64_COEFFICIENT:
            raise ValueError(f"existing_households for {block.block_id} exceeds safe CP-SAT integer bound")
        for cfg in block.configurations:
            if cfg.duration_periods > scenario.horizon_periods:
                continue
            values = {
                "crew_requirement": cfg.crew_requirement,
                "rehab_capacity": max(cfg.rehab_capacity.as_dict().values()),
                "sale_revenue_inr": cfg.sale_revenue_inr,
            }
            for name, value in values.items():
                if value > MAX_SAFE_INT64_COEFFICIENT:
                    raise ValueError(f"{name} for {block.block_id}/{cfg.configuration_id} exceeds safe CP-SAT integer bound")


def _validate_start_cost(block: Block, cfg: BlockConfiguration, start: int, cost_fn: CostFn) -> None:
    cost = cost_fn(block, cfg, start)
    if type(cost) is not int or not 0 <= cost <= MAX_SAFE_INT64_COEFFICIENT:
        raise ValueError(f"Cost for {block.block_id}/{cfg.configuration_id} at {start} is outside the safe integer range")


def build_cp_sat_model(
    scenario: Scenario,
    preset: str = "balanced",
    cost_fn: CostFn = default_cost_fn,
    fixed_starts: dict[str, tuple[str, int]] | None = None,
    min_unfixed_start_period: int = 0,
    enforce_public_bounds: bool = False,
) -> BuiltCpSatModel:
    """Assemble the full CP-SAT model for a validated Scenario."""
    validate_model_domains(scenario, enforce_public_bounds=enforce_public_bounds)
    if not 0 <= min_unfixed_start_period <= scenario.horizon_periods:
        raise ValueError("min_unfixed_start_period must be within the planning horizon")

    model = cp_model.CpModel()
    variables, req_blocks, cfg_map = create_start_variables(
        model=model,
        scenario=scenario,
        fixed_starts=fixed_starts,
        min_unfixed_start_period=min_unfixed_start_period,
    )
    if fixed_starts and (non_required := sorted(fixed_starts.keys() - req_blocks.keys())):
        raise ValueError(f"Fixed starts include non-required or unknown blocks {non_required}")

    structurally_feasible = add_required_construction_constraints(model, req_blocks, variables)
    if structurally_feasible:
        for bid, cid, start in variables:
            _validate_start_cost(req_blocks[bid], cfg_map[bid, cid], start, cost_fn)
    bounds = compute_objective_bounds(
        scenario,
        preset=preset,
        cost_fn=cost_fn if structurally_feasible else default_cost_fn,
        fixed_starts=fixed_starts if structurally_feasible else None,
        min_unfixed_start_period=min_unfixed_start_period,
    )
    if not structurally_feasible:
        dummy_makespan = model.new_int_var(0, scenario.horizon_periods, "makespan")
        return BuiltCpSatModel(
            cp_model=model,
            variables=variables,
            req_blocks=req_blocks,
            cfg_map=cfg_map,
            makespan_var=dummy_makespan,
            bounds=bounds,
            cost_fn=cost_fn,
            structurally_feasible=False,
        )

    makespan_var = model.new_int_var(bounds.dur_min, bounds.dur_max, "makespan")

    add_housing_cascade_constraints(model, scenario, req_blocks, cfg_map, variables)
    add_crew_constraints(model, scenario, cfg_map, variables)
    add_financial_constraints(model, scenario, req_blocks, cfg_map, variables, cost_fn=cost_fn)
    add_makespan_constraints(model, cfg_map, variables, makespan_var)

    # Integer-scaled linear objective
    obj_vars: list[cp_model.IntVar] = []
    obj_coeffs: list[int] = []
    for (bid, cid, start_t), var in variables.items():
        block = req_blocks[bid]
        cfg = cfg_map[(bid, cid)]
        c_val = cost_fn(block, cfg, start_t)
        coeff = bounds.cost_coeff(bid, c_val) + bounds.liv_coeff(bid, cfg.livelihood_penalty)
        if coeff != 0:
            obj_vars.append(var)
            obj_coeffs.append(coeff)

    dur_c = bounds.dur_coeff()
    obj_expr = cp_model.LinearExpr.weighted_sum(obj_vars, obj_coeffs) if obj_vars else 0
    if dur_c != 0:
        obj_expr = obj_expr + dur_c * (makespan_var - bounds.dur_min)

    model.minimize(obj_expr)

    return BuiltCpSatModel(
        cp_model=model,
        variables=variables,
        req_blocks=req_blocks,
        cfg_map=cfg_map,
        makespan_var=makespan_var,
        bounds=bounds,
        cost_fn=cost_fn,
        structurally_feasible=True,
    )
