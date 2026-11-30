"""Joint single-facility, return-to-block scheduler using integer CP-SAT."""
from __future__ import annotations

from time import perf_counter

from ortools.sat.python import cp_model

from .contracts import CATEGORIES, FacilityStart, Outcome, Scenario, Schedule, Shock, Start, Strategy


def solve(
    inputs: Scenario,
    strategy: Strategy = "balanced",
    *,
    seconds: float = 5,
    parent: Schedule | None = None,
    shock: Shock | None = None,
    sequential: bool = False,
) -> Outcome:
    began = perf_counter()
    horizon = inputs.horizon
    if (parent is None) != (shock is None) or (shock and shock.effective_period >= horizon):
        raise ValueError("A cost shock requires a parent schedule and a period within the planning horizon.")
    diagnostics = []
    eligible_sites = [(site, cfg) for site in inputs.sites for cfg in site.configurations
                      if site.eligible and cfg.geometry_validated and cfg.crews <= inputs.crews]
    _, baseline = inputs.baseline()
    eligible_sites = [(site, cfg) for site, cfg in eligible_sites if cfg.capacity.covers(baseline)]
    if not eligible_sites:
        diagnostics.append("No approved, geometrically eligible transit option covers each category's largest block demand within the crew limit.")
    eligible_blocks = {
        block.id: [cfg for cfg in block.configurations if block.eligible and cfg.geometry_validated
                   and cfg.capacity.covers(block.households) and cfg.crews <= inputs.crews]
        for block in inputs.blocks
    }
    for block_id, choices in eligible_blocks.items():
        if not choices:
            diagnostics.append(f"{block_id} has no eligible configuration with compatible permanent capacity and available crews.")
    if diagnostics:
        return Outcome(status="INFEASIBLE", diagnostics=diagnostics, solve_ms=1000 * (perf_counter() - began))

    model = cp_model.CpModel()
    periods = range(horizon + 1)
    expenditures = [[] for _ in periods]
    revenues = [[] for _ in periods]
    resources = [[] for _ in periods]
    capacities = {q: [[] for _ in periods] for q in CATEGORIES}
    occupancy = {q: [[] for _ in periods] for q in CATEGORIES}
    departure_terms = []
    distance_terms = []
    starts = {}
    arrivals = {}
    returns = {}
    parent_blocks = {row.id: row for row in parent.blocks} if parent else {}
    if parent and shock:
        old_facility = parent.facility if parent.facility.start < shock.effective_period else None
    else:
        old_facility = None

    for block in inputs.blocks:
        row_options = []
        for cfg in eligible_blocks[block.id]:
            span = cfg.duration + cfg.readiness + inputs.return_periods
            for t in range(inputs.move_in_periods, horizon - span + 1):
                row = Start(id=block.id, configuration=cfg.id, start=t, finish=t + cfg.duration,
                            move_in=t - inputs.move_in_periods, returned=t + span)
                old = parent_blocks.get(block.id)
                if shock:
                    if old and old.move_in < shock.effective_period:
                        if row != old:
                            continue
                    elif row.move_in < shock.effective_period:
                        continue
                flag = model.new_bool_var(f"block[{block.id},{cfg.id},{t}]")
                row_options.append((row, flag))
                multiplier = shock.increase_bps if shock and t >= shock.effective_period else 0
                expenditures[t].append(flag * cfg.cost(multiplier))
                expenditures[row.move_in].append(flag * block.households.total() * inputs.relocation_inr_per_household)
                expenditures[row.returned].append(flag * block.households.total() * inputs.relocation_inr_per_household)
                if row.finish + cfg.revenue_lag <= horizon:
                    revenues[row.finish + cfg.revenue_lag].append(flag * cfg.sale_revenue_inr)
                for p in range(t, row.finish):
                    resources[p].append(flag * cfg.crews)
                for q in CATEGORIES:
                    for p in range(row.move_in, row.returned):
                        occupancy[q][p].append(flag * getattr(block.households, q))
                departure_terms.append(flag * (row.returned - row.move_in) * block.households.total() * inputs.period_months)
        starts[block.id] = row_options
        model.add_exactly_one(flag for _, flag in row_options)
        arrivals[block.id] = sum(row.move_in * flag for row, flag in row_options)
        returns[block.id] = sum(row.returned * flag for row, flag in row_options)

    completed = model.new_int_var(0, horizon, "permanent_return_complete")
    model.add_max_equality(completed, list(returns.values()))
    past = [model.new_bool_var(f"remaining[{p}]") for p in periods]
    at_end = [model.new_bool_var(f"completed[{p}]") for p in periods]
    for p in periods:
        model.add(completed > p).only_enforce_if(past[p])
        model.add(completed <= p).only_enforce_if(past[p].Not())
        model.add(completed == p).only_enforce_if(at_end[p])
        model.add(completed != p).only_enforce_if(at_end[p].Not())

    facilities = []
    for site, cfg in eligible_sites:
        for t in range(horizon - cfg.duration - cfg.readiness + 1):
            row = FacilityStart(id=site.id, configuration=cfg.id, start=t, finish=t + cfg.duration,
                                operational=t + cfg.duration + cfg.readiness)
            if shock and ((old_facility and row != old_facility) or (not old_facility and t < shock.effective_period)):
                continue
            flag = model.new_bool_var(f"facility[{site.id},{cfg.id},{t}]")
            facilities.append((row, flag))
            multiplier = shock.increase_bps if shock and t >= shock.effective_period else 0
            expenditures[t].append(flag * cfg.cost(multiplier))
            distance_terms.append(flag * sum(block.households.total() * (min(100_000, max(0, site.distance_m.get(block.id, 0))) // 100)
                                             for block in inputs.blocks))
            for p in range(t, row.finish):
                resources[p].append(flag * cfg.crews)
            for p in range(row.operational, horizon + 1):
                for q in CATEGORIES:
                    capacities[q][p].append(flag * getattr(cfg.capacity, q))
                for condition, amount, kind in (
                    (past[p], site.operating_inr_per_period, "operating"),
                    (at_end[p], site.disposition_inr, "disposition"),
                ):
                    if amount:
                        applies = model.new_bool_var(f"{kind}[{site.id},{cfg.id},{t},{p}]")
                        model.add(applies <= flag)
                        model.add(applies <= condition)
                        model.add(applies >= flag + condition - 1)
                        expenditures[p].append(applies * amount)

    model.add_exactly_one(flag for _, flag in facilities)
    ready = sum(row.operational * flag for row, flag in facilities)
    for move_in in arrivals.values():
        model.add(move_in >= ready)
    if sequential:
        order = sorted(inputs.blocks, key=lambda block: (block.households.total(), block.id))
        for left, right in zip(order, order[1:]):
            model.add(returns[left.id] <= arrivals[right.id])

    cash = inputs.capital_inr
    for p in periods:
        for q in CATEGORIES:
            model.add(sum(occupancy[q][p]) <= sum(capacities[q][p]))
        model.add(sum(resources[p]) <= inputs.crews)
        cash += sum(revenues[p]) - sum(expenditures[p])
        model.add(cash >= 0)

    cost = model.new_int_var(0, 2 * 10**13, "cumulative_expenditure")
    model.add(cost == sum(term for row in expenditures for term in row))
    max_resident_months = sum(block.households.total() for block in inputs.blocks) * horizon * inputs.period_months
    resident_months = model.new_int_var(0, max_resident_months, "temporary_household_months")
    model.add(resident_months == sum(departure_terms))
    # Lexicographic secondary duration for cost and resident strategies. The balanced
    # objective scores one full horizon against spending the opening capital once.
    if strategy == "lowest_cost":
        objective = cost * (horizon + 1) + completed
    elif strategy == "fastest":
        objective = completed
    elif strategy == "resident_first":
        distance = sum(distance_terms)
        maximum_distance = sum(block.households.total() for block in inputs.blocks) * 1000
        objective = (resident_months * (maximum_distance + 1) + distance) * (horizon + 1) + completed
    else:
        cost_unit = max(1, inputs.capital_inr // 100)
        duration_unit = max(1, inputs.capital_inr // horizon)
        resident_unit = max(1, inputs.capital_inr // (4 * max(1, max_resident_months)))
        scaled_cost = model.new_int_var(0, 2 * 10**13 // cost_unit, "normalized_cost")
        model.add_division_equality(scaled_cost, cost, cost_unit)
        objective = scaled_cost * cost_unit + completed * duration_unit + resident_months * resident_unit
    model.minimize(objective)
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = min(12, max(0.1, seconds))
    solver.parameters.num_search_workers = 2
    solver.parameters.random_seed = 20
    status = solver.solve(model)
    name = solver.status_name(status)
    elapsed = 1000 * (perf_counter() - began)
    if name not in ("OPTIMAL", "FEASIBLE"):
        if name == "INFEASIBLE":
            diagnostics.append("No schedule satisfied all constraints. Review the available capital, construction crews and duration within the planning horizon.")
        if name == "UNKNOWN":
            diagnostics.append("The time limit expired without a feasible schedule or a proof of infeasibility.")
        return Outcome(status=name, diagnostics=diagnostics, solve_ms=elapsed)
    schedule = Schedule(
        facility=next(row for row, flag in facilities if solver.value(flag)),
        blocks=sorted((row for choices in starts.values() for row, flag in choices if solver.value(flag)),
                      key=lambda row: (row.start, row.id)),
    )
    return Outcome(status=name, schedule=schedule, objective=solver.objective_value,
                   bound=solver.best_objective_bound, solve_ms=elapsed)
