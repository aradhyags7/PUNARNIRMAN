"""Modular CP-SAT constraint builders matching Section 11 of the specification."""

from __future__ import annotations

from ortools.sat.python import cp_model

from .contracts import HOUSING_CATEGORIES, Block, BlockConfiguration, Scenario
from .objectives import CostFn, default_cost_fn

VarKey = tuple[str, str, int]  # (block_id, configuration_id, start_period)


def create_start_variables(
    model: cp_model.CpModel,
    scenario: Scenario,
    fixed_starts: dict[str, tuple[str, int]] | None = None,
    min_unfixed_start_period: int = 0,
) -> tuple[
    dict[VarKey, cp_model.IntVar],
    dict[str, Block],
    dict[tuple[str, str], BlockConfiguration],
]:
    """Create binary s[i,k,t] variables for valid starts within the horizon."""
    variables: dict[VarKey, cp_model.IntVar] = {}
    req_blocks: dict[str, Block] = {}
    cfg_map: dict[tuple[str, str], BlockConfiguration] = {}
    fixed = fixed_starts or {}
    horizon = scenario.horizon_periods

    for block in scenario.blocks:
        if not block.required_redevelopment:
            continue
        req_blocks[block.block_id] = block
        for cfg in block.configurations:
            cfg_map[(block.block_id, cfg.configuration_id)] = cfg
            if block.block_id in fixed:
                fixed_cfg_id, fixed_t = fixed[block.block_id]
                if cfg.configuration_id == fixed_cfg_id and 0 <= fixed_t <= horizon - cfg.duration_periods:
                    var = model.new_constant(1)
                    variables[(block.block_id, cfg.configuration_id, fixed_t)] = var
                continue

            max_start = horizon - cfg.duration_periods
            for t in range(min_unfixed_start_period, max_start + 1):
                var = model.new_bool_var(f"s_{block.block_id}_{cfg.configuration_id}_{t}")
                variables[(block.block_id, cfg.configuration_id, t)] = var

    return variables, req_blocks, cfg_map


def add_required_construction_constraints(
    model: cp_model.CpModel,
    req_blocks: dict[str, Block],
    variables: dict[VarKey, cp_model.IntVar],
) -> bool:
    """Enforce sum_{k,t} s[i,k,t] == 1 for every required block.

    Returns False if any required block has zero valid decision variables
    (immediate structural infeasibility within the planning horizon).
    """
    by_block: dict[str, list[cp_model.IntVar]] = {bid: [] for bid in req_blocks}
    for (bid, _, _), var in variables.items():
        by_block[bid].append(var)

    for bid, block_vars in by_block.items():
        if not block_vars:
            return False
        model.add_exactly_one(block_vars)
    return True


def add_housing_cascade_constraints(
    model: cp_model.CpModel,
    scenario: Scenario,
    req_blocks: dict[str, Block],
    cfg_map: dict[tuple[str, str], BlockConfiguration],
    variables: dict[VarKey, cp_model.IntVar],
    extra_starter_vars: dict[str, cp_model.IntVar] | None = None,
) -> None:
    """Enforce D[q, t] <= S[q] + Cap[q, t] for every category q and period t."""
    horizon = scenario.horizon_periods
    starter = scenario.starter_housing.as_dict()
    extras = extra_starter_vars or {}

    for category in HOUSING_CATEGORIES:
        s_q = starter[category]
        extra_var = extras.get(category)
        for t in range(horizon):
            terms: list[tuple[cp_model.IntVar, int]] = []
            for (bid, cid, tau), var in variables.items():
                block = req_blocks[bid]
                cfg = cfg_map[(bid, cid)]
                h_iq = getattr(block.existing_households, category)
                c_ikq = getattr(cfg.rehab_capacity, category)

                coeff = 0
                if tau <= t and h_iq > 0:
                    coeff += h_iq
                if tau + cfg.duration_periods <= t and c_ikq > 0:
                    coeff -= c_ikq
                if coeff != 0:
                    terms.append((var, coeff))

            lhs = cp_model.LinearExpr.weighted_sum([v for v, _ in terms], [c for _, c in terms]) if terms else 0
            if extra_var is not None:
                model.add(lhs - extra_var <= s_q)
            else:
                model.add(lhs <= s_q)


def add_crew_constraints(
    model: cp_model.CpModel,
    scenario: Scenario,
    cfg_map: dict[tuple[str, str], BlockConfiguration],
    variables: dict[VarKey, cp_model.IntVar],
) -> None:
    """Enforce sum_{tau <= t < tau + d} crew[i,k] * s[i,k,tau] <= W for every t."""
    horizon = scenario.horizon_periods
    max_crews = scenario.max_parallel_crews

    for t in range(horizon):
        active_vars: list[cp_model.IntVar] = []
        active_coeffs: list[int] = []
        for (bid, cid, tau), var in variables.items():
            cfg = cfg_map[(bid, cid)]
            if tau <= t < tau + cfg.duration_periods:
                active_vars.append(var)
                active_coeffs.append(cfg.crew_requirement)
        if active_vars:
            model.add(cp_model.LinearExpr.weighted_sum(active_vars, active_coeffs) <= max_crews)


def add_financial_constraints(
    model: cp_model.CpModel,
    scenario: Scenario,
    req_blocks: dict[str, Block],
    cfg_map: dict[tuple[str, str], BlockConfiguration],
    variables: dict[VarKey, cp_model.IntVar],
    cost_fn: CostFn = default_cost_fn,
    extra_capital_var: cp_model.IntVar | None = None,
) -> None:
    """Enforce K[t] = K_0 + Rev[t] - Exp[t] >= 0 for every t in 0..T-1."""
    horizon = scenario.horizon_periods
    k_0 = scenario.initial_capital_inr
    lag = scenario.finance_policy.sale_revenue_lag_periods

    for t in range(horizon):
        terms_vars: list[cp_model.IntVar] = []
        terms_coeffs: list[int] = []
        for (bid, cid, tau), var in variables.items():
            block = req_blocks[bid]
            cfg = cfg_map[(bid, cid)]
            net_outflow = 0
            if tau <= t:
                net_outflow += cost_fn(block, cfg, tau)
            if tau + cfg.duration_periods + lag <= t:
                net_outflow -= cfg.sale_revenue_inr
            if net_outflow != 0:
                terms_vars.append(var)
                terms_coeffs.append(net_outflow)

        lhs = cp_model.LinearExpr.weighted_sum(terms_vars, terms_coeffs) if terms_vars else 0
        if extra_capital_var is not None:
            model.add(lhs - extra_capital_var <= k_0)
        else:
            model.add(lhs <= k_0)


def add_makespan_constraints(
    model: cp_model.CpModel,
    cfg_map: dict[tuple[str, str], BlockConfiguration],
    variables: dict[VarKey, cp_model.IntVar],
    makespan_var: cp_model.IntVar,
) -> None:
    """Bind makespan variable M == max_{i,k,t} completion_period * s[i,k,t]."""
    completion_exprs = [
        (tau + cfg_map[(bid, cid)].duration_periods) * var
        for (bid, cid, tau), var in variables.items()
    ]
    if completion_exprs:
        model.add_max_equality(makespan_var, completion_exprs)
