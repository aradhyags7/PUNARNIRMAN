from itertools import product
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from shapely.geometry import box, mapping, shape

from app.config import Settings
from app.main import create_app
from app.redevelopment.contracts import Block, Configuration, Scenario, Shock, Site, Units
from app.redevelopment.geography import checked_boundary, facts
from app.redevelopment.solver import solve
from app.redevelopment.verification import verify
from app.services.runtime import open_runtime
from app.workers.worker import Worker


def configuration(homes, duration=2, cost=100, **changes):
    return Configuration(id="base", capacity=homes if isinstance(homes, Units) else Units(standard=homes),
                         duration=duration, crews=1, construction_inr=cost, geometry_validated=True, **changes)


def scenario(demands=(60, 80, 100), capacity=100):
    return Scenario(
        capital_inr=5000, horizon=12, crews=2, period_months=1,
        blocks=[Block(id=f"B{i}", households=Units(standard=n), eligible=True, configurations=[configuration(n)])
                for i, n in enumerate(demands)],
        sites=[Site(id="T0", eligible=True, configurations=[configuration(capacity)])],
    )


def test_reused_transit_capacity_and_permanent_return():
    inputs = scenario()
    outcome = solve(inputs, "fastest")
    assert outcome.status == "OPTIMAL"
    replay = verify(inputs, outcome.schedule)
    assert replay.accepted and replay.peak_transit == 100 and replay.completion_period == 8
    assert replay.periods[-1].permanent_households.total() == 240
    assert sum(len(state.relocations) for state in replay.periods) == 3
    assert sum(len(state.returns) for state in replay.periods) == 3
    assert replay.household_months == 480


def test_insufficient_transit_and_category_incompatibility():
    assert solve(scenario(capacity=79)).status == "INFEASIBLE"
    inputs = scenario((60,))
    inputs.blocks[0].households = Units(standard=50, accessible=10)
    inputs.blocks[0].configurations[0].capacity = Units(standard=50, accessible=10)
    inputs.sites[0].configurations[0].capacity = Units(standard=95, accessible=5)
    assert solve(inputs).status == "INFEASIBLE"


def test_parallel_development_advantage_with_same_nominal_capacity():
    inputs = scenario((30, 40, 100))
    joint = solve(inputs, "fastest")
    baseline = solve(inputs, "fastest", sequential=True)
    report = verify(inputs, joint.schedule)
    assert report.accepted and report.completion_period == 6
    assert any(len(state.active_blocks) == 2 and state.transit_households.total() == 70 for state in report.periods)
    assert verify(inputs, baseline.schedule).completion_period == 8


def test_readiness_permanent_return_and_conservation_are_replayed():
    inputs = scenario()
    inputs.sites[0].configurations[0].readiness = 1
    inputs.blocks[0].configurations[0].readiness = 1
    candidate = solve(inputs, "fastest").schedule
    report = verify(inputs, candidate)
    assert report.accepted and min(row.move_in for row in candidate.blocks) >= 3
    row = next(row for row in candidate.blocks if row.id == "B0")
    assert report.periods[row.finish].transit_occupants["B0"].total() == 60
    invalid = candidate.model_copy(update={"blocks": [
        entry.model_copy(update={"returned": entry.finish}) if entry.id == "B0" else entry for entry in candidate.blocks]})
    assert not verify(inputs, invalid).accepted
    assert not verify(inputs, candidate.model_copy(update={"blocks": candidate.blocks + candidate.blocks[:1]})).accepted
    assert not verify(inputs, candidate.model_copy(update={"blocks": candidate.blocks[:-1]})).accepted
    early = candidate.model_copy(update={"facility": candidate.facility.model_copy(update={"operational": 1})})
    assert verify(inputs, early).checks["readiness_and_return"] == "failed"


def test_financial_deadlock_and_no_credit_before_revenue_realization():
    inputs = scenario((40, 80))
    inputs.capital_inr = 100
    inputs.sites[0].configurations[0].construction_inr = 10
    inputs.blocks[0].configurations[0].construction_inr = 80
    inputs.blocks[1].configurations[0] = configuration(80, cost=75, sale_revenue_inr=100)
    assert solve(inputs, "lowest_cost", sequential=True).status == "INFEASIBLE"
    outcome = solve(inputs, "lowest_cost")
    report = verify(inputs, outcome.schedule)
    assert report.accepted and outcome.schedule.blocks[0].id == "B1"
    assert outcome.schedule.blocks[1].start >= outcome.schedule.blocks[0].finish + 1
    assert report.realized_revenue_inr == 100 and report.minimum_cash_inr == 15


def test_shock_preserves_committed_payments_and_resident_placements():
    inputs = scenario()
    original = solve(inputs, "fastest").schedule
    shock = Shock(effective_period=3)
    revised = solve(inputs, "fastest", parent=original, shock=shock).schedule
    base = verify(inputs, original)
    report = verify(inputs, revised, parent=original, shock=shock)
    assert report.accepted and report.checks["commitments"] == "passed"
    assert report.periods[:3] == base.periods[:3]
    assert report.total_expenditure_inr == base.total_expenditure_inr + 50


def test_known_invalid_geometry_is_not_selected():
    inputs = scenario((60,))
    inputs.blocks[0].configurations[0].geometry_validated = False
    assert solve(inputs).status == "INFEASIBLE"


def test_exact_reference_includes_idle_time_parallel_starts_and_configuration_choices():
    inputs = scenario((30, 40), capacity=100)
    inputs.horizon = 7
    inputs.blocks[0].configurations.append(Configuration(id="quick", capacity=Units(standard=30), duration=1,
                                                         crews=2, construction_inr=180, geometry_validated=True))
    options = [[(config, start) for config in block.configurations
                for start in range(inputs.horizon + 1 - config.duration)] for block in inputs.blocks]
    exact = []
    for site_start in range(inputs.horizon - 1):
        site_finish = site_start + 2
        for choices in product(*options):
            if min(time for _, time in choices) < site_finish:
                continue
            completion = max(start + config.duration for config, start in choices)
            for t in range(inputs.horizon + 1):
                active = [i for i, (config, start) in enumerate(choices) if start <= t < start + config.duration]
                if sum(choices[i][0].crews for i in active) + int(site_start <= t < site_finish) > 2:
                    break
                if sum(inputs.blocks[i].households.total() for i in active) > 100:
                    break
            else:
                exact.append((100 + sum(config.construction_inr for config, _ in choices), completion))
    outcome = solve(inputs, "lowest_cost")
    replay = verify(inputs, outcome.schedule)
    assert replay.accepted and (replay.total_expenditure_inr, replay.completion_period) == min(exact)


def test_boundary_validation_uses_a_local_metric_crs():
    assert facts(checked_boundary(mapping(box(151.196, -33.872, 151.198, -33.870))))["metric_crs"] == "EPSG:32756"
    with pytest.raises(ValueError, match="self-intersecting"):
        checked_boundary({"type": "Polygon", "coordinates": [[[0, 0], [.003, .003], [.003, 0], [0, .003], [0, 0]]]})


def test_dynamic_geojson_project_worker_plan_and_immutable_history(tmp_path):
    root = Path(__file__).resolve().parents[3]
    demo = json.loads((root / "frontend" / "src" / "redevelopment" / "demo.json").read_bytes())
    inputs = Settings(state_dir=tmp_path)
    with TestClient(create_app(inputs)) as client, open_runtime(inputs) as runtime:
        boundary = mapping(box(72.85390, 19.03732, 72.85581, 19.03930))
        inspected = client.post("/api/v2/boundaries/inspect", json={"boundary": boundary})
        assert inspected.status_code == 200
        boundary_geometry = shape(boundary)
        preview = inspected.json()["existing_preview"]["features"]
        assert len(preview) > 100 and all(boundary_geometry.buffer(1e-8).covers(shape(row["geometry"])) for row in preview)
        created = client.post("/api/v2/projects", json={"name": "Clicked boundary test",
                                                         "boundary": boundary, "boundary_confirmed": True})
        assert created.status_code == 201
        project = created.json()
        prefix = f"/api/v2/projects/{project['id']}"

        def job(path, body):
            outcome = client.post(path, json=body)
            assert outcome.status_code == 202, outcome.text
            assert Worker(runtime).poll_once()
            state = client.get(f"/api/v2/jobs/{outcome.json()['id']}").json()
            assert state["state"] == "SUCCEEDED", state
            return state["result"]

        job(prefix + "/analyze", {"version": 1, "target": 3})
        analyzed = client.get(prefix).json()
        assets = analyzed["assets"]
        assert analyzed["version"] == 2 and assets["satellite"]["url"]
        assert len(assets["blocks"]["features"]) == 3
        assert len(assets["layers"]["study_buildings"]["features"]) > 100
        shape_boundary = shape(boundary)
        assert all(shape_boundary.buffer(1e-7).covers(shape(f["geometry"])) for f in assets["blocks"]["features"])
        site_route = prefix + "/transit-sites/inspect"
        site = client.post(site_route, json={"version": 2, "boundary": demo["review"]["sites"][0]["geometry"]})
        assert site.status_code == 200 and site.json()["issues"] == [] and site.json()["area_m2"] >= 250
        overlapping = client.post(site_route, json={"version": 2, "boundary": boundary})
        assert overlapping.status_code == 200
        assert "Transit cannot occupy the redevelopment area." in overlapping.json()["issues"]
        job(prefix + "/configurations", {"version": 2, "review": demo["review"]})
        result = job(prefix + "/optimize", {"version": 3, "strategy": "balanced"})
        plan_id = result["plan_id"]
        plan = client.get(f"/api/v2/plans/{plan_id}").json()
        assert plan["verification"]["periods"][-1]["permanent_households"] == {"standard": 211, "accessible": 17, "livelihood": 12}
        assert client.get(prefix + "/plans").json()[0]["id"] == plan_id
        job(prefix + "/analyze", {"version": 3, "target": 2})
        assert client.get(prefix).json()["version"] == 4
        assert "prepared" not in client.get(prefix).json()
        assert client.get(f"/api/v2/plans/{plan_id}").json() == plan
