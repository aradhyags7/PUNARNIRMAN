import json
from dataclasses import replace
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.schemas import CostIncreaseDisruption
from app.services.runtime import open_runtime
from app.storage import Database
from app.verification import verify_schedule
from app.workers.queue import Delivery
from app.workers.worker import Worker

FIXTURE_ID = "TEST_FINANCE_001"
DHARAVI_ID = "DHARAVI_SPATIAL_DEMO"


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    return Settings(state_dir=tmp_path, max_active_jobs=1)


def test_real_plan_survives_restart_and_replans_with_independent_cash_replay(settings):
    with TestClient(create_app(settings)) as client:
        assert client.get("/api/v1/health").json()["queue_mode"] == "local"
        assert FIXTURE_ID in {row["scenario_id"] for row in client.get("/api/v1/scenarios").json()}
        response = client.post("/api/v1/optimize", json={"scenario_id": FIXTURE_ID, "preset": "cost"})
        assert response.status_code == 202
        job_id = response.json()["job_id"]
        assert client.get(f"/api/v1/jobs/{job_id}").json()["status"] == "QUEUED"

    with open_runtime(settings) as runtime:
        worker = Worker(runtime)
        assert worker.poll_once()
        assert worker.execute(job_id)
        assert runtime.jobs.get_required(job_id).attempts == 1

    with TestClient(create_app(settings)) as client, open_runtime(settings) as runtime:
        job = client.get(f"/api/v1/jobs/{job_id}").json()
        assert job["status"] == "SUCCEEDED"
        plan_id = job["plan_id"]
        plan = client.get(f"/api/v1/plans/{plan_id}").json()
        assert plan["verification_status"] == "ACCEPTED"
        assert plan["preset"] == "economic"
        assert plan["metrics"]["total_cost_inr"] == 100_000_000
        assert plan["metrics"]["final_cash_balance_inr"] == 20_000_000
        assert plan["metrics"]["total_modelled_households"] == 5
        assert plan["metrics"]["households_accounted_for"] == 5
        assert plan["dataset_kind"] == "synthetic"
        assert plan["max_parallel_crews"] == 1
        assert len(plan["scenario_hash"]) == 64

        response = client.post(
            f"/api/v1/plans/{plan_id}/replan",
            json={
                "plan_id": plan_id,
                "disruption": {"effective_period": 2, "increase_basis_points": 2_500},
            },
        )
        assert response.status_code == 202
        assert Worker(runtime).poll_once()
        child_job = client.get("/api/v1/jobs/" + response.json()["job_id"]).json()
        assert child_job["status"] == "SUCCEEDED"
        child_id = child_job["plan_id"]
        child = client.get(f"/api/v1/plans/{child_id}").json()
        report = client.get(f"/api/v1/plans/{child_id}/verification").json()
        assert child["parent_plan_id"] == plan_id
        assert child["schedule"][0] == plan["schedule"][0]
        assert child["metrics"]["total_cost_inr"] == 115_000_000
        assert child["metrics"]["final_cash_balance_inr"] == 5_000_000
        assert report["verdict"] == "ACCEPTED"
        assert report["financial_summary"]["final_cash_balance_inr"] == 5_000_000
        assert client.get(f"/api/v1/plans/{plan_id}").json() == plan
        assert client.post(
            f"/api/v1/plans/{child_id}/replan",
            json={"plan_id": child_id, "disruption": {"effective_period": 2, "increase_basis_points": 2_500}},
        ).status_code == 409


def test_idempotency_limits_and_successful_infeasible_solve(settings):
    with TestClient(create_app(settings)) as client, open_runtime(settings) as runtime:
        payload = {"scenario_id": FIXTURE_ID, "overrides": {"initial_capital_inr": 30_000_000}}
        headers = {"Idempotency-Key": "financial-demo"}
        first = client.post("/api/v1/optimize", json=payload, headers=headers)
        assert first.status_code == 202
        assert client.post("/api/v1/optimize", json=payload, headers=headers).json() == first.json()
        conflict = client.post("/api/v1/optimize", json={"scenario_id": FIXTURE_ID}, headers=headers)
        assert conflict.status_code == 409
        assert client.post("/api/v1/optimize", json=payload).status_code == 429

        assert Worker(runtime).poll_once()
        job_id = first.json()["job_id"]
        job = client.get(f"/api/v1/jobs/{job_id}").json()
        assert (job["status"], job["solver_status"], job["plan_id"]) == ("SUCCEEDED", "INFEASIBLE", None)
        result = client.get(f"/api/v1/jobs/{job_id}/result").json()
        assert result["status"] == "INFEASIBLE"
        assert result["diagnostics"]["additional_initial_capital_inr"] == 10_000_000
        assert client.get(f"/api/v1/scenarios/{FIXTURE_ID}").json()["initial_capital_inr"] == 60_000_000


def test_dharavi_verified_schedule_links_to_published_blocks_and_preserves_commitments(settings):
    source = Path(__file__).resolve().parents[3] / "data" / "processed" / "dharavi" / "blocks.geojson"
    mapped_blocks = {feature["properties"]["block_id"] for feature in json.loads(source.read_text(encoding="utf-8"))["features"]}

    with TestClient(create_app(settings)) as client, open_runtime(settings) as runtime:
        worker = Worker(runtime)

        def solve(path, payload):
            submitted = client.post(path, json=payload)
            assert submitted.status_code == 202
            job_id = submitted.json()["job_id"]
            assert worker.poll_once()
            outcome = client.get(f"/api/v1/jobs/{job_id}/result")
            assert outcome.status_code == 200
            plan = outcome.json()
            replay = client.get(f"/api/v1/jobs/{job_id}/verification")
            assert replay.status_code == 200
            assert replay.json()["verdict"] == "ACCEPTED"
            assert replay.json()["period_states"] == plan["period_states"]
            assert {"scenario_land_eligibility", "final_rehabilitation_accounting"} <= {
                check["check_id"] for check in replay.json()["checks"] if check["passed"]
            }
            assert sum(block["construction_expenditure_inr"] for block in plan["block_details"].values()) == plan["metrics"]["total_cost_inr"]
            return plan

        original = solve("/api/v1/optimize", {"scenario_id": DHARAVI_ID})
        assert original["dataset_kind"] == "synthetic"
        assert original["period_months"] == 6
        scenario = client.get(f"/api/v1/scenarios/{DHARAVI_ID}").json()
        configurations = {
            (block["block_id"], config["configuration_id"]): config
            for block in scenario["blocks"] for config in block["configurations"]
        }
        for entry in original["schedule"]:
            key = (entry["block_id"], entry["configuration_id"])
            details = original["block_details"][entry["block_id"]]
            assert details["height_m"] == configurations[key]["height_m"]
            assert details["gross_floor_area_m2"] == configurations[key]["gross_floor_area_m2"]
        assert {entry["block_id"] for entry in original["schedule"]} == set(original["block_details"])
        assert all(block_id == block["geometry_id"] in mapped_blocks for block_id, block in original["block_details"].items())
        assert original["period_states"][-1]["period"] == original["horizon_periods"]
        plan_id = original["plan_id"]
        revised = solve(f"/api/v1/plans/{plan_id}/replan", {
            "plan_id": plan_id,
            "disruption": {"effective_period": 2, "increase_basis_points": 2_500},
        })
        assert revised["parent_plan_id"] == plan_id
        assert revised["metrics"]["total_cost_inr"] > original["metrics"]["total_cost_inr"]
        early = [entry for entry in original["schedule"] if entry["start_period"] < 2]
        assert early and early == [entry for entry in revised["schedule"] if entry["start_period"] < 2]
        assert all(original["block_details"][entry["block_id"]] == revised["block_details"][entry["block_id"]] for entry in early)
        for before, after in zip(original["period_states"][:2], revised["period_states"][:2], strict=True):
            for key in ("cash_balance_inr", "construction_expenditure_inr", "vacant_housing", "available_crews"):
                assert before[key] == after[key]


def test_public_validation_and_asset_allowlist(settings, tmp_path):
    assets = tmp_path / "assets" / FIXTURE_ID
    assets.mkdir(parents=True)
    (assets / "blocks.geojson").write_text('{"type":"FeatureCollection","features":[]}', encoding="utf-8")
    (assets / "unpublished.json").write_text("{}", encoding="utf-8")
    settings = replace(settings, assets_dir=assets.parent, max_request_bytes=256)
    with TestClient(create_app(settings)) as client:
        root = f"/api/v1/scenarios/{FIXTURE_ID}/assets"
        assert set(client.get(root).json()["assets"]) == {"blocks.geojson"}
        assert client.get(f"{root}/blocks.geojson").status_code == 200
        assert client.get(f"{root}/unpublished.json").status_code == 404
        assert client.get("/api/v1/benchmarks").status_code == 200
        invalid = client.post("/api/v1/optimize", json={"scenario_id": FIXTURE_ID, "overrides": {"blocks": []}})
        assert invalid.json()["error"]["code"] == "INVALID_REQUEST"
        assert invalid.status_code == 422
        assert client.post("/api/v1/optimize", content=b" " * 257).status_code == 413


def test_worker_exposes_rejection_evidence_without_publishing_a_plan(settings, monkeypatch):
    from app.workers import worker as worker_module

    solve = worker_module.solve

    def incomplete_candidate(*args, **kwargs):
        schedule = solve(*args, **kwargs)
        return schedule.model_copy(update={"schedule": schedule.schedule[:-1]})

    monkeypatch.setattr(worker_module, "solve", incomplete_candidate)
    with TestClient(create_app(settings)) as client, open_runtime(settings) as runtime:
        job_id = client.post("/api/v1/optimize", json={"scenario_id": FIXTURE_ID}).json()["job_id"]
        assert Worker(runtime).poll_once()
        job = client.get(f"/api/v1/jobs/{job_id}").json()
        assert job["status"] == "FAILED"
        assert job["plan_id"] is None
        report = client.get(f"/api/v1/jobs/{job_id}/verification").json()
        assert report["verdict"] == "REJECTED"
        assert any(check["check_id"] == "required_blocks_exactly_once" and not check["passed"] for check in report["checks"])
        assert client.get(f"/api/v1/plans/{report['plan_id']}").status_code == 404


def test_sqs_dispatch_recovers_publication_failure_and_ignores_duplicate(settings):
    class Queue:
        def __init__(self):
            self.reject_publication = True
            self.messages = []
            self.acknowledged = []

        def publish(self, job_id):
            if self.reject_publication:
                raise OSError("SQS unavailable")
            self.messages.extend([Delivery(job_id, "first"), Delivery(job_id, "duplicate")])

        def receive(self):
            return self.messages.pop(0) if self.messages else None

        def acknowledge(self, delivery):
            self.acknowledged.append(delivery.receipt)

    with TestClient(create_app(settings)) as client, open_runtime(settings) as runtime:
        response = client.post("/api/v1/optimize", json={"scenario_id": FIXTURE_ID})
        assert response.status_code == 202
        job_id = response.json()["job_id"]
        queue = Queue()
        worker = Worker(runtime, queue)
        with pytest.raises(OSError):
            worker.poll_once()
        assert runtime.work.ready(unpublished_only=True) == [(job_id, 0)]
        queue.reject_publication = False
        assert worker.poll_once()
        assert worker.poll_once()
        assert queue.acknowledged == ["first", "duplicate"]
        assert runtime.jobs.get_required(job_id).attempts == 1


def test_abandoned_claim_is_recovered_and_old_attempt_cannot_mutate_result(settings):
    with TestClient(create_app(settings)) as client, open_runtime(settings) as runtime:
        job_id = client.post("/api/v1/optimize", json={"scenario_id": FIXTURE_ID}).json()["job_id"]
        abandoned = runtime.work.claim(job_id, settings.lease_seconds)
        assert abandoned is not None
        runtime.work.database.execute(
            "UPDATE job_requests SET lease_expires_at = '2000-01-01T00:00:00+00:00' WHERE job_id = ?", (job_id,)
        )
        assert runtime.work.recover_expired() == 1
        runtime.work.database.execute(
            "UPDATE job_requests SET available_at = '2000-01-01T00:00:00+00:00' WHERE job_id = ?", (job_id,)
        )
        assert Worker(runtime).poll_once()
        job = runtime.jobs.get_required(job_id)
        assert job.is_completed and job.attempts == 2
        from app.storage import StaleAttemptError
        with pytest.raises(StaleAttemptError):
            runtime.work.fail(abandoned, "ABANDONED", "An older worker attempted to fail this result.")


def test_v1_storage_migration_preserves_completed_plan_and_artifacts(settings):
    with TestClient(create_app(settings)) as client, open_runtime(settings) as runtime:
        job_id = client.post("/api/v1/optimize", json={"scenario_id": FIXTURE_ID}).json()["job_id"]
        assert Worker(runtime).poll_once()
        plan = runtime.results.load_plan(job_id)
    with Database(settings.state_dir / "jobs.sqlite3") as database:
        database.execute("DROP TABLE job_requests")
        database.execute("PRAGMA user_version = 1")
    with open_runtime(settings) as runtime:
        assert runtime.jobs.get_required(job_id).is_completed
        assert runtime.results.load_plan(job_id) == plan
        assert runtime.work.database.query_all("PRAGMA foreign_key_check") == []


def test_independent_replay_rejects_rescheduling_a_frozen_start(settings):
    with TestClient(create_app(settings)) as client, open_runtime(settings) as runtime:
        job_id = client.post("/api/v1/optimize", json={"scenario_id": FIXTURE_ID}).json()["job_id"]
        assert Worker(runtime).poll_once()
        original = runtime.results.load_schedule(job_id)
        altered = original.model_copy(update={"schedule": [
            item.model_copy(update={
                "start_period": item.start_period + 1, "completion_period": item.completion_period + 1,
            }) for item in original.schedule
        ]})
        scenario = runtime.scenarios.load_required(FIXTURE_ID)
        report = verify_schedule(
            scenario, altered, "mutation",
            disruption=CostIncreaseDisruption(effective_period=2, increase_basis_points=2_500),
            previous_schedule=original,
        )
        assert not report.verified
        assert [check.check_id for check in report.checks if not check.passed] == [
            "pre_disruption_commitments_preserved"
        ]
