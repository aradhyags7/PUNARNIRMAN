"""Run bounded transit-return comparisons and publish a separately labelled demo snapshot."""
from __future__ import annotations

from hashlib import sha256
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from time import perf_counter

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from app.redevelopment.configuration import Review, generate
from app.redevelopment.contracts import Block, Configuration, Scenario, Site, Units
from app.redevelopment.geography import analyze, checked_boundary, facts
from app.redevelopment.projects import dumps
from app.redevelopment.solver import solve
from app.redevelopment.verification import verify


def synthetic(demand, capacity, *, horizon=16, crews=3):
    def options(amount):
        return [
            Configuration(id="Standard", capacity=Units(standard=amount), duration=2, crews=1,
                          construction_inr=9_000_000 + amount * 100_000, geometry_validated=True),
            Configuration(id="Accelerated", capacity=Units(standard=amount), duration=1, crews=2,
                          construction_inr=12_000_000 + amount * 100_000, geometry_validated=True),
        ]
    return Scenario(horizon=horizon, capital_inr=600_000_000, crews=crews,
                    blocks=[Block(id=f"B{i:02}", eligible=True, households=Units(standard=n), configurations=options(n))
                            for i, n in enumerate(demand)],
                    sites=[Site(id="T01", eligible=True, configurations=options(capacity)[:1], operating_inr_per_period=50_000)])


def benchmark(inputs, strategy):
    results = {}
    for label, sequential in (("joint", False), ("sequential_smallest_first", True)):
        outcome = solve(inputs, strategy, seconds=6, sequential=sequential)
        row = outcome.model_dump(exclude={"schedule"})
        if outcome.schedule:
            start = perf_counter()
            report = verify(inputs, outcome.schedule)
            row["verification_ms"] = (perf_counter() - start) * 1000
            row["metrics"] = report.model_dump(exclude={"periods", "checks"})
            row["facility"] = outcome.schedule.facility.model_dump()
            site = next(site for site in inputs.sites if site.id == outcome.schedule.facility.id)
            option = next(option for option in site.configurations if option.id == outcome.schedule.facility.configuration)
            row["transit_capacity"] = option.capacity.model_dump()
            row["transit_construction_inr"] = sum(state.expenditure.transit_construction for state in report.periods)
            results[label] = (row, outcome.schedule, report)
        else:
            results[label] = (row, None, None)
    return results


def main():
    demo_path = ROOT / "frontend/src/redevelopment/demo.json"
    demo = json.loads(demo_path.read_bytes())
    rows = {}
    cases = {
        "small_reuse": synthetic([60, 80, 100], 100),
        "insufficient_transit": synthetic([60, 80, 100], 79),
        "parallel_small": synthetic([30, 40, 100], 100),
        "medium_7_blocks": synthetic([28, 35, 46, 57, 31, 76, 58], 100, horizon=25),
        "larger_12_blocks": synthetic([23, 20, 41, 32, 73, 43, 59, 35, 54, 40, 98, 37], 112, horizon=32, crews=4),
    }
    for label, inputs in cases.items():
        rows[label] = {key: result[0] for key, result in benchmark(inputs, "fastest").items()}
        print(label, *(record["status"] for record in rows[label].values()), flush=True)
    with TemporaryDirectory() as cache:
        geo = checked_boundary(demo["boundary"])
        assets = analyze(demo["boundary"], demo["target"], Path(cache), lambda stage: None)
        prepared = generate(geo, assets, Review.model_validate(demo["review"]))
        inputs = Scenario.model_validate(prepared["scenario"])
        results = benchmark(inputs, "balanced")
        rows["dharavi_project"] = {key: result[0] for key, result in results.items()}
        selected, schedule, replay = results["joint"]
        if not schedule or not replay or not replay.accepted:
            raise RuntimeError("The demo did not produce an independently verified plan.")
        snapshot = {
            "version": "2.0", "kind": "cached_verified_demonstration", "name": demo["name"],
            "facts": facts(geo), "assets": assets, "review": demo["review"], "prepared": prepared,
            "boundary": demo["boundary"], "scenario": prepared["scenario"],
            "scenario_sha256": sha256(dumps(prepared["scenario"]).encode()).hexdigest(),
            "solver": selected, "schedule": schedule.model_dump(), "verification": replay.model_dump(),
            "baseline": {"status": results["sequential_smallest_first"][0]["status"],
                         "solve_ms": results["sequential_smallest_first"][0]["solve_ms"],
                         "verification": results["sequential_smallest_first"][0].get("metrics")},
            "partition": assets["partition"], "provenance": assets["provenance"],
        }
        # Repartition a separately selected study boundary and regenerate the options before solving.
        selected_boundary = {"type": "Polygon", "coordinates": [[
            [72.85390, 19.03732], [72.85581, 19.03732], [72.85581, 19.03930],
            [72.85390, 19.03930], [72.85390, 19.03732],
        ]]}
        selected_geometry = checked_boundary(selected_boundary)
        selected_assets = analyze(selected_boundary, 3, Path(cache), lambda stage: None)
        selected_options = generate(selected_geometry, selected_assets, Review.model_validate(demo["review"]))
        outputs = benchmark(Scenario.model_validate(selected_options["scenario"]), "balanced")
        rows["separately_selected_kumbhar_wada"] = {
            "boundary": selected_boundary, "area_m2": facts(selected_geometry)["area_m2"],
            "building_footprints": len(selected_assets["layers"]["study_buildings"]["features"]),
            "blocks": selected_assets["partition"]["actual"],
            **{key: result[0] for key, result in outputs.items()},
        }
    out = ROOT / "benchmarks/results/redevelopment_v2.json"
    out.write_text(json.dumps(rows, indent=2) + "\n", encoding="utf-8")
    archive = ROOT / "data/demo/punarnirman_v2_verified_snapshot.json"
    archive.parent.mkdir(parents=True, exist_ok=True)
    archive.write_text(json.dumps(snapshot, separators=(",", ":")) + "\n", encoding="utf-8")
    print("Dharavi", selected["status"], selected["metrics"], flush=True)


if __name__ == "__main__":
    main()
