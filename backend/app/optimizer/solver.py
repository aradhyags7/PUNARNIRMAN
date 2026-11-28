"""CP-SAT solver execution and status/telemetry recording (Section 11.10)."""

from __future__ import annotations

import math
import time

import ortools
from ortools.sat.python import cp_model

from .contracts import (
    MAX_PUBLIC_SOLVE_SECONDS,
    Scenario,
    ScheduleResult,
    SolverStatus,
    coerce_scenario,
)
from .extraction import extract_schedule_from_solver, summarize_schedule_economics
from .model import build_cp_sat_model
from .objectives import CostFn, default_cost_fn, evaluate_schedule_objective, validate_preset


def _map_cp_sat_status(cp_status: int) -> SolverStatus:
    if cp_status == cp_model.OPTIMAL:
        return SolverStatus.OPTIMAL
    if cp_status == cp_model.FEASIBLE:
        return SolverStatus.FEASIBLE
    if cp_status == cp_model.INFEASIBLE:
        return SolverStatus.INFEASIBLE
    if cp_status == cp_model.MODEL_INVALID:
        return SolverStatus.MODEL_INVALID
    return SolverStatus.UNKNOWN


def solve(
    scenario: Scenario,
    preset: str = "balanced",
    time_limit_seconds: float = 10.0,
    *,
    num_search_workers: int = 2,
    random_seed: int = 42,
    enforce_public_bounds: bool = False,
    cost_fn: CostFn = default_cost_fn,
    fixed_starts: dict[str, tuple[str, int]] | None = None,
    min_unfixed_start_period: int = 0,
) -> ScheduleResult:
    """Solve a Scenario with OR-Tools CP-SAT and return a ScheduleResult."""
    start_ns = time.perf_counter_ns()
    valid_preset = validate_preset(preset)

    if not math.isfinite(time_limit_seconds) or time_limit_seconds <= 0:
        raise ValueError("time_limit_seconds must be finite and positive")
    if enforce_public_bounds and time_limit_seconds > MAX_PUBLIC_SOLVE_SECONDS:
        raise ValueError(
            f"time_limit_seconds {time_limit_seconds} exceeds public limit {MAX_PUBLIC_SOLVE_SECONDS}"
        )

    sc = coerce_scenario(scenario)

    try:
        built = build_cp_sat_model(
            scenario=sc,
            preset=valid_preset,
            cost_fn=cost_fn,
            fixed_starts=fixed_starts,
            min_unfixed_start_period=min_unfixed_start_period,
            enforce_public_bounds=enforce_public_bounds,
        )
    except Exception as exc:
        elapsed_ms = (time.perf_counter_ns() - start_ns) / 1_000_000.0
        res = ScheduleResult(
            scenario_id=sc.scenario_id,
            status=SolverStatus.ERROR,
            preset=valid_preset,
            solver_runtime_ms=elapsed_ms,
            schedule=[],
            diagnostics={"error": str(exc)},
        )
        res.set_solver_metadata(
            algorithm="cp_sat",
            solver_version=f"ortools-{ortools.__version__}",
            time_limit_seconds=time_limit_seconds,
            num_search_workers=num_search_workers,
            random_seed=random_seed,
        )
        return res

    if not built.structurally_feasible:
        elapsed_ms = (time.perf_counter_ns() - start_ns) / 1_000_000.0
        res = ScheduleResult(
            scenario_id=sc.scenario_id,
            status=SolverStatus.INFEASIBLE,
            preset=valid_preset,
            solver_runtime_ms=elapsed_ms,
            schedule=[],
            diagnostics={"reason": "At least one required block has no admissible start within the horizon"},
        )
        res.set_solver_metadata(
            algorithm="cp_sat",
            solver_version=f"ortools-{ortools.__version__}",
            time_limit_seconds=time_limit_seconds,
            num_search_workers=num_search_workers,
            random_seed=random_seed,
        )
        return res

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = float(time_limit_seconds)
    solver.parameters.num_search_workers = max(1, min(2, int(num_search_workers)))
    solver.parameters.random_seed = int(random_seed)

    cp_status = solver.solve(built.cp_model)
    elapsed_ms = (time.perf_counter_ns() - start_ns) / 1_000_000.0
    mapped_status = _map_cp_sat_status(cp_status)

    schedule = []
    obj_val: float | None = None
    best_bound: float | None = None
    obj_gap: float | None = None
    econ: dict[str, int] = {}

    if mapped_status in (SolverStatus.OPTIMAL, SolverStatus.FEASIBLE):
        schedule = extract_schedule_from_solver(solver, built.variables, built.cfg_map)
        exact_obj = evaluate_schedule_objective(sc, schedule, built.bounds, cost_fn=cost_fn)
        obj_val = float(exact_obj)
        best_bound = float(solver.best_objective_bound)
        if mapped_status == SolverStatus.OPTIMAL:
            best_bound = obj_val
            obj_gap = 0.0
        elif obj_val > 0:
            obj_gap = max(0.0, (obj_val - best_bound) / obj_val)
        else:
            obj_gap = 0.0
        econ = summarize_schedule_economics(sc, schedule, cost_fn=cost_fn)

    res = ScheduleResult(
        scenario_id=sc.scenario_id,
        status=mapped_status,
        preset=valid_preset,
        solver_runtime_ms=elapsed_ms,
        objective_value=obj_val,
        best_objective_bound=best_bound,
        schedule=schedule,
        diagnostics={"error": solver.solution_info()} if mapped_status == SolverStatus.MODEL_INVALID else None,
    )
    res.set_solver_metadata(
        algorithm="cp_sat",
        solver_version=f"ortools-{ortools.__version__}",
        time_limit_seconds=time_limit_seconds,
        num_search_workers=solver.parameters.num_search_workers,
        random_seed=random_seed,
        objective_gap=obj_gap,
        wall_time_seconds=solver.wall_time,
        **econ,
    )
    return res
