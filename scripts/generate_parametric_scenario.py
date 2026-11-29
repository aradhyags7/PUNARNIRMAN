"""Generate a CPWD-referenced parametric cost-estimation Dharavi scenario.

Preserves dharavi_spatial_demo.json untouched and writes a separately versioned
scenario (DHARAVI_PARAMETRIC_CPWD_V1) where BOTH rehabilitation GFA and the
separate 32% hypothetical cross-subsidy market-sale GFA incur full construction,
infrastructure, and contingency expenditure (zero uncharged saleable area).
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from app.optimizer import CostIncreaseDisruption, ReplanRequest, replan, solve
from app.schemas import CostIncreaseDisruption as SchemaDisruption
from app.schemas import Scenario
from app.verification import verify_schedule

BASE_RATE_INR_PER_M2 = 28_500
DEMOLITION_INR_PER_M2 = 1_200
INFRA_RATE = 0.08
CONTINGENCY_RATE = 0.05
ACCELERATED_MOBILIZATION_RATE = 0.18
# Separate hypothetical cross-subsidy free-sale component (never uses rehab units):
CROSS_SUBSIDY_GFA_RATIO = 0.32
SALE_REALIZATION_INR_PER_M2 = 135_000


def compute_parametric_economics(rehab_gfa: float, is_accelerated: bool) -> dict[str, float | int]:
    """Compute itemized expenditure across rehab + saleable GFA and saleable revenue."""
    saleable_gfa = round(rehab_gfa * CROSS_SUBSIDY_GFA_RATIO, 1)
    total_built_gfa = rehab_gfa + saleable_gfa

    base_rehab = rehab_gfa * BASE_RATE_INR_PER_M2
    base_sale = saleable_gfa * BASE_RATE_INR_PER_M2
    base_total = base_rehab + base_sale

    demolition = rehab_gfa * DEMOLITION_INR_PER_M2
    infra = base_total * INFRA_RATE
    contingency = base_total * CONTINGENCY_RATE
    subtotal = base_total + demolition + infra + contingency
    accel_premium = subtotal * ACCELERATED_MOBILIZATION_RATE if is_accelerated else 0.0

    total_cost_inr = int(round((subtotal + accel_premium) / 100_000) * 100_000)
    sale_revenue_inr = int(round((saleable_gfa * SALE_REALIZATION_INR_PER_M2) / 100_000) * 100_000)
    return {
        "rehab_gfa_m2": rehab_gfa,
        "saleable_gfa_m2": saleable_gfa,
        "total_built_gfa_m2": round(total_built_gfa, 1),
        "base_construction_inr": int(round(base_total)),
        "demolition_inr": int(round(demolition)),
        "infra_allowance_inr": int(round(infra)),
        "contingency_inr": int(round(contingency)),
        "accelerated_premium_inr": int(round(accel_premium)),
        "total_cost_inr": total_cost_inr,
        "sale_revenue_inr": sale_revenue_inr,
    }


def main() -> None:
    demo_path = ROOT / "data" / "synthetic" / "dharavi_spatial_demo.json"
    demo = json.loads(demo_path.read_text(encoding="utf-8"))

    blocks = []
    audit_rows = []
    for block in demo["blocks"]:
        new_cfgs = []
        for cfg in block["configurations"]:
            rehab_gfa = float(cfg["gross_floor_area_m2"])
            econ = compute_parametric_economics(rehab_gfa, cfg["configuration_id"] == "Accelerated")
            audit_rows.append({"block_id": block["block_id"], "configuration_id": cfg["configuration_id"], **econ})
            new_cfgs.append(
                {
                    **cfg,
                    "total_cost_inr": econ["total_cost_inr"],
                    "sale_revenue_inr": econ["sale_revenue_inr"],
                    "provenance_ref": "DHARAVI_PARAMETRIC_CPWD_V1",
                }
            )
        blocks.append(
            {
                **block,
                "provenance_ref": "DHARAVI_PARAMETRIC_CPWD_V1",
                "configurations": new_cfgs,
            }
        )

    parametric = {
        **demo,
        "scenario_id": "DHARAVI_PARAMETRIC_CPWD_V2",
        "name": "Dharavi parametric cost model (CPWD-referenced v2)",
        "dataset_kind": "estimated",
        "initial_capital_inr": 450_000_000,
        "blocks": blocks,
        "provenance": [
            {
                "id": "DHARAVI_PARAMETRIC_CPWD_V1",
                "category": "estimated",
                "source_name": "CPWD Plinth Area Rates & Maharashtra PWD SoR reference band (parametric v2)",
                "source_url": None,
                "dataset_version": "2.0",
                "acquisition_date": None,
                "retrieved_at": None,
                "license": None,
                "method": (
                    "Full-cost parametric model: base RCC construction INR 28,500/m2 applied to BOTH "
                    "rehabilitation GFA (52 m2/unit, never sold) and a separate 32% cross-subsidy market-sale GFA, "
                    "plus demolition INR 1,200/m2 on existing rehab footprint GFA, +8% external infrastructure, "
                    "+5% contingency (+18% mobilization for 1-period accelerated). Assumed sale revenue applies "
                    "exclusively to the 32% market-sale GFA at INR 1,35,000/m2."
                ),
                "limitations": [
                    "Reference construction rates are parametric benchmarks, not official Dharavi contractor quotations.",
                    "Omitted expenses: land acquisition, debt interest/IDC, monthly transit rent, SRA/MCGM statutory premiums, and brokerage.",
                    "Starter housing (64 standard, 9 accessible, 15 livelihood) is assumed available at period 0 with unmodelled prior capital.",
                    "Hypothetical cross-subsidy sale revenue is not a guarantee of market absorption or statutory FSI approval.",
                ],
            }
        ],
    }

    sc = Scenario.model_validate(parametric)
    res = solve(sc.model_dump(mode="json"), preset="balanced", time_limit_seconds=10.0, num_search_workers=1)
    assert res.status.value in ("OPTIMAL", "FEASIBLE"), f"Parametric scenario unexpected status: {res.status}"
    rep = verify_schedule(sc.model_dump(mode="json"), res.model_dump(mode="json"), plan_id="CHECK_PARAMETRIC")
    assert rep.verdict.value == "ACCEPTED", f"Verifier rejected parametric scenario: {rep.discrepancies}"

    # Verify +25% cost-shock replanning at period 2
    rev_disruption = CostIncreaseDisruption(effective_period=2, increase_basis_points=2500)
    rev_res = replan(
        sc.model_dump(mode="json"),
        res.model_dump(mode="json"),
        ReplanRequest(
            plan_id="CHECK_PARAMETRIC",
            disruption=rev_disruption,
            preset="balanced",
        ),
        time_limit_seconds=10.0,
        num_search_workers=1,
    )
    assert rev_res.status.value in ("OPTIMAL", "FEASIBLE"), f"Parametric replan unexpected status: {rev_res.status}"
    rev_rep = verify_schedule(
        sc.model_dump(mode="json"),
        rev_res.model_dump(mode="json"),
        plan_id="CHECK_PARAMETRIC_REPLAN",
        disruption=SchemaDisruption.model_validate(rev_disruption.model_dump(mode="json")),
        previous_schedule=res.model_dump(mode="json"),
    )
    assert rev_rep.verdict.value == "ACCEPTED", f"Verifier rejected parametric replan: {rev_rep.discrepancies}"

    out_path = ROOT / "data" / "synthetic" / "dharavi_parametric_cpwd_v2.json"
    out_path.write_text(json.dumps(parametric, indent=2), encoding="utf-8")

    print(
        json.dumps(
            {
                "original_solver": res.status.value,
                "original_verifier": rep.verdict.value,
                "original_total_cost_inr": rep.financial_summary.total_cost_inr,
                "original_realized_revenue_inr": rep.financial_summary.realized_revenue_within_horizon_inr,
                "original_min_cash_inr": rep.financial_summary.min_cash_balance_inr,
                "original_final_cash_inr": rep.financial_summary.final_cash_balance_inr,
                "replan_solver": rev_res.status.value,
                "replan_verifier": rev_rep.verdict.value,
                "replan_total_cost_inr": rev_rep.financial_summary.total_cost_inr,
                "replan_min_cash_inr": rev_rep.financial_summary.min_cash_balance_inr,
                "replan_final_cash_inr": rev_rep.financial_summary.final_cash_balance_inr,
                "audit_rows": audit_rows,
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
