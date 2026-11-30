"""Exercise a real project revision, solve and replan over the frontend's API proxy."""
from __future__ import annotations

from hashlib import sha256
import json
from pathlib import Path
import sys
from time import monotonic, sleep
from urllib.request import Request, urlopen


def run(origin):
    fixture = json.loads((Path(__file__).resolve().parents[1] / "frontend/src/redevelopment/demo.json").read_bytes())

    def request(endpoint, payload=None):
        data = json.dumps(payload).encode() if payload is not None else None
        with urlopen(Request(origin + "/api/v2" + endpoint, data=data, headers={"Content-Type": "application/json"}), timeout=15) as response:
            return json.load(response)

    def wait(endpoint, payload):
        accepted = request(endpoint, payload)
        until = monotonic() + 120
        while monotonic() < until:
            record = request("/jobs/" + accepted["id"])
            if record["state"] == "SUCCEEDED":
                return record["result"]
            if record["state"] == "FAILED":
                raise RuntimeError(record["error"])
            sleep(.25)
        raise RuntimeError("V2 workflow job timed out.")

    cached = request("/demo/cached")
    encoded = json.dumps(cached["scenario"], sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
    assert cached["scenario_sha256"] == sha256(encoded).hexdigest()
    assert cached["kind"] == "cached_verified_demonstration" and cached["verification"]["accepted"]

    project = request("/projects", {"name": fixture["name"], "boundary": fixture["boundary"], "boundary_confirmed": True})
    route = "/projects/" + project["id"]
    analysis = wait(route + "/analyze", {"version": project["version"], "target": fixture["target"]})
    prepared = wait(route + "/configurations", {"version": analysis["project_version"], "review": fixture["review"]})
    result = wait(route + "/optimize", {"version": prepared["project_version"], "strategy": "balanced"})
    if not result.get("plan_id"):
        raise RuntimeError(f"No verified plan: {result}")
    original = request("/plans/" + result["plan_id"])
    verification = original["verification"]
    assert verification["accepted"] and verification["peak_transit"] == 100
    assert sum(verification["periods"][-1]["permanent_households"].values()) == 240
    stress = wait("/plans/" + result["plan_id"] + "/replan", {"effective_period": 4, "increase_bps": 2500})
    if not stress.get("plan_id"):
        raise RuntimeError(f"No verified cost shock plan: {stress}")
    revised = request("/plans/" + stress["plan_id"])
    assert revised["parent_id"] == original["id"]
    assert revised["verification"]["checks"]["commitments"] == "passed"
    assert revised["verification"]["periods"][:4] == verification["periods"][:4]
    print("Verified V2 project, transit reuse, permanent return and cost shock through the frontend proxy.")
    print(json.dumps({"status": original["solver"]["status"], "completion_period": verification["completion_period"],
                      "total_cost_inr": verification["total_expenditure_inr"], "peak_transit": verification["peak_transit"],
                      "shock_cost_inr": revised["verification"]["total_expenditure_inr"]}))


if __name__ == "__main__":
    run(sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:5173")
