"""Bounded resource infeasibility diagnostics (Section 17).

Implements:
- Diagnostic A: minimum additional starter housing required (capital fixed)
- Diagnostic B: minimum additional initial capital required (starter housing fixed)

Never combines independent minimum values as jointly sufficient.
Distinguishes optimal minimum vs sufficient adjustment vs unknown on timeout.
"""

from __future__ import annotations

import time
from ortools.sat.python import cp_model

from .constraints import (
    add_crew_constraints,
    add_financial_constraints,
    add_housing_cascade_constraints,
    add_required_construction_constraints,
    create_start_variables,
)
from .contracts import (
    HOUSING_CATEGORIES,
    DiagnosticsResult,
    HousingCounts,
    Scenario,
    coerce_scenario,
)
from .model import validate_model_domains
from .solver import solve


def diagnose(
    scenario: Scenario,
    time_limit_seconds: float = 10.0,
    *,
    num_search_workers: int = 2,
    random_seed: int = 42,
) -> DiagnosticsResult:
    """Diagnose housing and capital bottlenecks for an infeasible Scenario."""
    start_ns = time.perf_counter_ns()
    sc = coerce_scenario(scenario)
    validate_model_domains(sc)

    if time_limit_seconds <= 0:
        raise ValueError("time_limit_seconds must be positive")

    # Quick structural check: horizon vs block duration
    horizon = sc.horizon_periods
    structural_issues: list[str] = []
    for block in sc.blocks:
        if not block.required_redevelopment:
            continue
        if all(cfg.duration_periods > horizon for cfg in block.configurations):
            structural_issues.append(
                f"Block {block.block_id} has no configuration with duration <= horizon ({horizon})."
            )
        if all(cfg.crew_requirement > sc.max_parallel_crews for cfg in block.configurations):
            structural_issues.append(
                f"Block {block.block_id} requires more crews than max_parallel_crews ({sc.max_parallel_crews})."
            )

    if structural_issues:
        elapsed_ms = (time.perf_counter_ns() - start_ns) / 1_000_000.0
        return DiagnosticsResult(
            status="INFEASIBLE",
            summary="Scenario is structurally infeasible regardless of starter housing or capital.",
            starter_housing_status="infeasible",
            capital_status="infeasible",
            explanations=structural_issues,
            checks=[{"check": "structural_horizon_and_crews", "passed": False}],
            solver_runtime_ms=elapsed_ms,
        )

    # First check if the original scenario is already feasible
    per_budget = max(0.5, float(time_limit_seconds) / 3.0)
    base_check = solve(
        sc,
        preset="balanced",
        time_limit_seconds=per_budget,
        num_search_workers=num_search_workers,
        random_seed=random_seed,
    )
    if base_check.status.value in ("OPTIMAL", "FEASIBLE"):
        elapsed_ms = (time.perf_counter_ns() - start_ns) / 1_000_000.0
        return DiagnosticsResult(
            status="NOT_NEEDED",
            summary="Scenario is feasible as configured; no additional starter housing or capital is required.",
            starter_housing_status="not_applicable",
            capital_status="not_applicable",
            explanations=["Base feasibility check succeeded."],
            checks=[{"check": "base_feasibility", "passed": True}],
            solver_runtime_ms=elapsed_ms,
        )

    # Diagnostic A: Minimum additional starter housing (keeping initial capital fixed)
    diag_a_housing: HousingCounts | None = None
    diag_a_status = "unknown"
    explanations: list[str] = []
    checks: list[dict[str, object]] = []

    req_blocks = [b for b in sc.blocks if b.required_redevelopment]
    max_hh = {
        cat: sum(getattr(b.existing_households, cat) for b in req_blocks)
        for cat in HOUSING_CATEGORIES
    }

    model_a = cp_model.CpModel()
    vars_a, req_map_a, cfg_map_a = create_start_variables(model_a, sc)
    ok_a = add_required_construction_constraints(model_a, req_map_a, vars_a)
    if ok_a:
        extra_starter_vars = {
            cat: model_a.new_int_var(0, max_hh[cat], f"extra_starter_{cat}")
            for cat in HOUSING_CATEGORIES
        }
        add_housing_cascade_constraints(
            model_a, sc, req_map_a, cfg_map_a, vars_a, extra_starter_vars=extra_starter_vars
        )
        add_crew_constraints(model_a, sc, cfg_map_a, vars_a)
        add_financial_constraints(model_a, sc, req_map_a, cfg_map_a, vars_a)
        model_a.minimize(sum(extra_starter_vars.values()))

        solver_a = cp_model.CpSolver()
        solver_a.parameters.max_time_in_seconds = per_budget
        solver_a.parameters.num_search_workers = max(1, min(2, int(num_search_workers)))
        solver_a.parameters.random_seed = int(random_seed)
        res_a = solver_a.solve(model_a)

        if res_a == cp_model.OPTIMAL:
            diag_a_housing = HousingCounts(
                standard=solver_a.value(extra_starter_vars["standard"]),
                accessible=solver_a.value(extra_starter_vars["accessible"]),
                livelihood=solver_a.value(extra_starter_vars["livelihood"]),
            )
            diag_a_status = "minimum"
            explanations.append(
                f"Diagnostic A (capital fixed): minimum additional starter housing is {diag_a_housing.as_dict()}."
            )
            checks.append({"check": "diagnostic_a_starter_housing", "status": "OPTIMAL"})
        elif res_a == cp_model.FEASIBLE:
            diag_a_housing = HousingCounts(
                standard=solver_a.value(extra_starter_vars["standard"]),
                accessible=solver_a.value(extra_starter_vars["accessible"]),
                livelihood=solver_a.value(extra_starter_vars["livelihood"]),
            )
            diag_a_status = "sufficient"
            explanations.append(
                f"Diagnostic A (capital fixed): sufficient additional starter housing found (not proven minimum): {diag_a_housing.as_dict()}."
            )
            checks.append({"check": "diagnostic_a_starter_housing", "status": "FEASIBLE"})
        elif res_a == cp_model.INFEASIBLE:
            diag_a_status = "infeasible"
            explanations.append(
                "Diagnostic A (capital fixed): additional starter housing alone cannot restore feasibility (capital, crew, or horizon bottleneck remains)."
            )
            checks.append({"check": "diagnostic_a_starter_housing", "status": "INFEASIBLE"})
        else:
            diag_a_status = "unknown"
            explanations.append("Diagnostic A (capital fixed): diagnostic search timed out (UNKNOWN).")
            checks.append({"check": "diagnostic_a_starter_housing", "status": "UNKNOWN"})
    else:
        diag_a_status = "infeasible"

    # Diagnostic B: Minimum additional initial capital (keeping starter housing fixed)
    diag_b_capital: int | None = None
    diag_b_status = "unknown"
    max_total_cost = sum(
        max((c.total_cost_inr for c in b.configurations), default=0) for b in req_blocks
    )

    model_b = cp_model.CpModel()
    vars_b, req_map_b, cfg_map_b = create_start_variables(model_b, sc)
    ok_b = add_required_construction_constraints(model_b, req_map_b, vars_b)
    if ok_b:
        extra_cap_var = model_b.new_int_var(0, max_total_cost, "extra_initial_capital_inr")
        add_housing_cascade_constraints(model_b, sc, req_map_b, cfg_map_b, vars_b)
        add_crew_constraints(model_b, sc, cfg_map_b, vars_b)
        add_financial_constraints(
            model_b, sc, req_map_b, cfg_map_b, vars_b, extra_capital_var=extra_cap_var
        )
        model_b.minimize(extra_cap_var)

        solver_b = cp_model.CpSolver()
        solver_b.parameters.max_time_in_seconds = per_budget
        solver_b.parameters.num_search_workers = max(1, min(2, int(num_search_workers)))
        solver_b.parameters.random_seed = int(random_seed)
        res_b = solver_b.solve(model_b)

        if res_b == cp_model.OPTIMAL:
            diag_b_capital = int(solver_b.value(extra_cap_var))
            diag_b_status = "minimum"
            explanations.append(
                f"Diagnostic B (starter housing fixed): minimum additional initial capital is {diag_b_capital} INR."
            )
            checks.append({"check": "diagnostic_b_initial_capital", "status": "OPTIMAL"})
        elif res_b == cp_model.FEASIBLE:
            diag_b_capital = int(solver_b.value(extra_cap_var))
            diag_b_status = "sufficient"
            explanations.append(
                f"Diagnostic B (starter housing fixed): sufficient additional initial capital found (not proven minimum): {diag_b_capital} INR."
            )
            checks.append({"check": "diagnostic_b_initial_capital", "status": "FEASIBLE"})
        elif res_b == cp_model.INFEASIBLE:
            diag_b_status = "infeasible"
            explanations.append(
                "Diagnostic B (starter housing fixed): additional capital alone cannot restore feasibility (housing, crew, or horizon bottleneck remains)."
            )
            checks.append({"check": "diagnostic_b_initial_capital", "status": "INFEASIBLE"})
        else:
            diag_b_status = "unknown"
            explanations.append("Diagnostic B (starter housing fixed): diagnostic search timed out (UNKNOWN).")
            checks.append({"check": "diagnostic_b_initial_capital", "status": "UNKNOWN"})
    else:
        diag_b_status = "infeasible"

    if diag_a_status == "minimum" or diag_b_status == "minimum":
        overall_status = "OPTIMAL"
    elif diag_a_status == "sufficient" or diag_b_status == "sufficient":
        overall_status = "FEASIBLE"
    elif diag_a_status == "unknown" or diag_b_status == "unknown":
        overall_status = "UNKNOWN"
    else:
        overall_status = "INFEASIBLE"

    if diag_a_status in ("minimum", "sufficient") and diag_b_status in ("minimum", "sufficient"):
        explanations.append(
            "Note: Diagnostic A and Diagnostic B are computed independently; their values are not claimed to be jointly required or combined."
        )

    elapsed_ms = (time.perf_counter_ns() - start_ns) / 1_000_000.0
    return DiagnosticsResult(
        status=overall_status,  # type: ignore[arg-type]
        summary="; ".join(explanations) if explanations else "Diagnostics completed.",
        additional_starter_housing=diag_a_housing,
        starter_housing_status=diag_a_status,  # type: ignore[arg-type]
        additional_initial_capital_inr=diag_b_capital,
        capital_status=diag_b_status,  # type: ignore[arg-type]
        explanations=explanations,
        checks=checks,
        solver_runtime_ms=elapsed_ms,
    )
