"""Generate a CPWD-referenced parametric cost-estimation Dharavi scenario.

Preserves dharavi_spatial_demo.json untouched and writes a separately versioned
scenario (DHARAVI_PARAMETRIC_CPWD_V1) with explicit cost-per-m2 breakdown and
separate hypothetical incentive cross-subsidy revenue assumptions.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from app.optimizer import solve
from app.schemas import Scenario
from app.verification import verify_schedule

BASE_RATE_INR_PER_M2 = 28_500
DEMOLITION_INR_PER_M2 = 1_200
INFRA_RATE = 0.08
CONTINGENCY_RATE = 0.05
ACCELERATED_MOBILIZATION_RATE = 0.18
# Hypothetical incentive sale component modeled separately from rehab units (never sold):
# assumed 32% of rehab GFA as cross-subsidy market area realizing INR 1,35,000 / m2.
CROSS_SUBSIDY_GFA_RATIO = 0.32
SALE_REALIZATION_INR_PER_M2 = 135_000


def main() -> None:
    demo_path = ROOT / "data" / "synthetic" / "dharavi_spatial_demo.json"
    demo = json.loads(demo_path.read_text(encoding="utf-8"))

    blocks = []
    for block in demo["blocks"]:
        new_cfgs = []
        for cfg in block["configurations"]:
            gfa = float(cfg["gross_floor_area_m2"])
            base_construction = gfa * BASE_RATE_INR_PER_M2
            demolition = gfa * DEMOLITION_INR_PER_M2
            infra = base_construction * INFRA_RATE
            contingency = base_construction * CONTINGENCY_RATE
            subtotal = base_construction + demolition + infra + contingency
            if cfg["configuration_id"] == "Accelerated":
                subtotal *= 1.0 + ACCELERATED_MOBILIZATION_RATE
            total_cost = int(round(subtotal / 100_000) * 100_000)

            incentive_sale_gfa = gfa * CROSS_SUBSIDY_GFA_RATIO
            sale_rev = int(round((incentive_sale_gfa * SALE_REALIZATION_INR_PER_M2) / 100_000) * 100_000)

            new_cfgs.append(
                {
                    **cfg,
                    "total_cost_inr": total_cost,
                    "sale_revenue_inr": sale_rev,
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
        "scenario_id": "DHARAVI_PARAMETRIC_CPWD_V1",
        "name": "Dharavi parametric cost model (CPWD-referenced)",
        "dataset_kind": "estimated",
        "initial_capital_inr": 360_000_000,
        "blocks": blocks,
        "provenance": [
            {
                "id": "DHARAVI_PARAMETRIC_CPWD_V1",
                "category": "estimated",
                "source_name": "CPWD Plinth Area Rates & Maharashtra PWD SoR reference band (parametric)",
                "source_url": None,
                "dataset_version": "1.0",
                "acquisition_date": None,
                "retrieved_at": None,
                "license": None,
                "method": (
                    "Parametric cost model: base RCC residential construction INR 28,500/m2 GFA + "
                    "demolition INR 1,200/m2 + 8% external infrastructure + 5% contingency (+18% for 1-period accelerated). "
                    "Rehabilitation units are never sold; sale revenue represents a separate hypothetical 32% cross-subsidy market-sale envelope at INR 1,35,000/m2."
                ),
                "limitations": [
                    "Reference construction rates are parametric benchmarks, not official Dharavi contractor quotations.",
                    "Demolition, transit allowances, and financing costs outside upfront expenditure remain simplified.",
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

    out_path = ROOT / "data" / "synthetic" / "dharavi_parametric_cpwd_v1.json"
    out_path.write_text(json.dumps(parametric, indent=2), encoding="utf-8")
    print(
        f"Wrote {out_path} | solver={res.status.value} | verifier={rep.verdict.value} | "
        f"final_cash={rep.financial_summary.final_cash_balance_inr} | min_cash={rep.financial_summary.min_cash_balance_inr}"
    )


if __name__ == "__main__":
    main()
