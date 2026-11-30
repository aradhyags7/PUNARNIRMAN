"""Exercise a running API and worker against financial and Dharavi fixtures."""

from __future__ import annotations

import argparse
import json
import time
from urllib.request import Request, urlopen


def smoke(base: str, timeout: float, *, spatial: bool = False) -> None:
    api = base.rstrip("/") + "/api/v1"

    def request(path: str, payload=None):
        body = json.dumps(payload).encode() if payload is not None else None
        req = Request(api + path, data=body, headers={"Content-Type": "application/json"})
        with urlopen(req, timeout=10) as response:
            return json.load(response)

    def plan_for(submission: dict) -> dict:
        job_id = submission["job_id"]
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            job = request(f"/jobs/{job_id}")
            if job["status"] == "FAILED":
                raise RuntimeError(f"Job {job_id} failed: {job['error']}")
            if job["status"] == "SUCCEEDED":
                if not job["plan_id"]:
                    raise RuntimeError(f"Expected a feasible fixture, got {job['solver_status']}")
                return request(f"/plans/{job['plan_id']}")
            time.sleep(1)
        raise TimeoutError(f"Job {job_id} did not finish")

    health = request("/health")
    original = plan_for(request("/optimize", {"scenario_id": "TEST_FINANCE_001"}))
    parent = original["plan_id"]
    revised = plan_for(request(f"/plans/{parent}/replan", {
        "plan_id": parent,
        "disruption": {"effective_period": 2, "increase_basis_points": 2_500},
    }))
    report = request(f"/plans/{revised['plan_id']}/verification")
    if (
        revised["parent_plan_id"] != parent
        or report["verdict"] != "ACCEPTED"
        or original["metrics"]["final_cash_balance_inr"] != 20_000_000
        or revised["metrics"]["final_cash_balance_inr"] != 5_000_000
        or report["financial_summary"]["final_cash_balance_inr"] != 5_000_000
    ):
        raise RuntimeError("Unexpected verification or cash balance for the synthetic fixture")
    print(f"{health['queue_mode']} queue: verified original and replanned financial fixture.")


    if spatial:
        scenario_id = "DHARAVI_SPATIAL_DEMO"
        scenario = request(f"/scenarios/{scenario_id}")
        required = {b["block_id"] for b in scenario["blocks"] if b["required_redevelopment"]}
        total_households = sum(sum(b["existing_households"].values()) for b in scenario["blocks"])

        def check_spatial(plan: dict) -> None:
            report = request(f"/plans/{plan['plan_id']}/verification")
            if report["verdict"] != "ACCEPTED" or report["plan_id"] != plan["plan_id"]:
                raise RuntimeError("Spatial plan did not pass matching independent verification")
            if plan["scenario_id"] != scenario_id or report["scenario_id"] != scenario_id:
                raise RuntimeError("Spatial result belongs to another scenario")
            scheduled = [item["block_id"] for item in plan["schedule"]]
            if set(scheduled) != required or len(scheduled) != len(required):
                raise RuntimeError("Spatial schedule does not cover each required block exactly once")
            states = plan["period_states"]
            if [state["period"] for state in states] != list(range(scenario["horizon_periods"] + 1)):
                raise RuntimeError("Missing or unordered spatial period states")
            cash = 0
            for index, state in enumerate(states):
                expected_inflow = scenario["initial_capital_inr"] if index == 0 else 0
                if state["capital_inflow_inr"] != expected_inflow:
                    raise RuntimeError(f"Unexpected capital inflow at period {state['period']}")
                cash += state["capital_inflow_inr"] + state["sale_revenue_inr"] - state["construction_expenditure_inr"]
                if cash != state["cash_balance_inr"] or cash < 0:
                    raise RuntimeError(f"Spatial cash balance mismatch at period {state['period']}")
                if any(value < 0 for value in state["vacant_housing"].values()):
                    raise RuntimeError(f"Housing deficit at period {state['period']}")
            metrics = plan["metrics"]
            if metrics["total_modelled_households"] != total_households or metrics["households_accounted_for"] != total_households:
                raise RuntimeError("Spatial household accounting mismatch")
            if cash != metrics["final_cash_balance_inr"] or min(s["cash_balance_inr"] for s in states) != metrics["min_cash_balance_inr"]:
                raise RuntimeError("Spatial financial metrics disagree with period states")
            if sum(s["construction_expenditure_inr"] for s in states) != metrics["total_cost_inr"]:
                raise RuntimeError("Spatial total cost disagrees with period states")

        spatial_original = plan_for(request("/optimize", {"scenario_id": scenario_id, "preset": "balanced"}))
        check_spatial(spatial_original)
        effective = 2
        spatial_parent = spatial_original["plan_id"]
        spatial_revised = plan_for(request(f"/plans/{spatial_parent}/replan", {
            "plan_id": spatial_parent,
            "disruption": {"effective_period": effective, "increase_basis_points": 2500},
        }))
        check_spatial(spatial_revised)
        if spatial_revised["parent_plan_id"] != spatial_parent:
            raise RuntimeError("Spatial replan has wrong parent")
        def committed(plan):
            return {tuple(item[k] for k in ("block_id", "configuration_id", "start_period", "completion_period"))
                    for item in plan["schedule"] if item["start_period"] < effective}
        if committed(spatial_original) != committed(spatial_revised):
            raise RuntimeError("Spatial replan changed earlier commitments")
        print(f"Dharavi: {total_households} modelled households, {len(required)} required blocks; original and replanned results independently verified.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base_url", help="API origin, e.g. http://127.0.0.1:8000")
    parser.add_argument("--timeout", type=float, default=90, help="Job polling deadline in seconds")
    parser.add_argument("--spatial", action="store_true", help="Also solve and replan the Dharavi demonstration.")
    args = parser.parse_args()
    smoke(args.base_url, args.timeout, spatial=args.spatial)
