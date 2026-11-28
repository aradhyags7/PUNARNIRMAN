"""Exercise a running API and worker against the synthetic financial fixture."""

from __future__ import annotations

import argparse
import json
import time
from urllib.request import Request, urlopen


def smoke(base: str, timeout: float) -> None:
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


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base_url", help="API origin, e.g. http://127.0.0.1:8000")
    parser.add_argument("--timeout", type=float, default=90, help="Job polling deadline in seconds")
    args = parser.parse_args()
    smoke(args.base_url, args.timeout)
