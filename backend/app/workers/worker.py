"""Execute one durable optimization job and publish only independently checked plans."""

from __future__ import annotations

import logging
import signal
from threading import Event

from app.config import Settings
from app.optimizer import diagnose, replan, solve
from app.schemas import ScheduleResult, SolverStatus, coerce_schedule_result
from app.services.planning import accepted_result, build_plan
from app.services.runtime import Runtime, open_runtime
from app.storage import JobRecord, StaleAttemptError
from app.storage.job_work import JobInput
from app.verification import verify_schedule

from .queue import SqsQueue

LOG = logging.getLogger(__name__)


class Worker:
    def __init__(self, runtime: Runtime, queue: SqsQueue | None = None) -> None:
        self.runtime = runtime
        self.queue = queue

    def poll_once(self) -> bool:
        if self.queue is None and self.runtime.projects.poll(self.runtime.settings.solve_seconds):
            return True
        work = self.runtime.work
        work.recover_expired()
        if self.queue is None:
            ready = work.ready()
            return bool(ready and self.execute(ready[0][0]))
        for job_id, attempts in work.ready(unpublished_only=True, limit=8):
            self.queue.publish(job_id)
            work.mark_published(job_id, attempts)
        delivery = self.queue.receive()
        if delivery is None:
            return False
        if self.execute(delivery.job_id):
            self.queue.acknowledge(delivery)
        return True

    def execute(self, job_id: str) -> bool:
        """Return whether a delivery can be acknowledged."""
        runtime = self.runtime
        work = runtime.work
        job = work.claim(job_id, runtime.settings.lease_seconds)
        if job is None:
            existing = runtime.jobs.get(job_id)
            return existing is None or existing.is_terminal
        try:
            request = work.load(job_id)
            if request is None:
                raise RuntimeError("Claimed job has no request snapshot")
            self._execute_claimed(job, request)
        except StaleAttemptError:
            return False
        except Exception:
            LOG.exception("Job %s attempt %s failed", job_id, job.attempts)
            try:
                work.fail(job, "WORKER_ERROR", "The optimization worker could not finish the job.", retry=True)
            except StaleAttemptError:
                return False
        return True

    def _execute_claimed(self, job: JobRecord, request: JobInput) -> None:
        runtime = self.runtime
        scenario = request.scenario
        disruption = request.replan.disruption if request.replan else None
        previous = None
        budget = runtime.settings.solve_seconds
        if request.replan:
            parent = accepted_result(runtime, request.replan.plan_id)
            previous = runtime.results.load_schedule(parent.job_id)
            raw_schedule = replan(
                scenario, previous, request.replan, time_limit_seconds=budget, enforce_public_bounds=True,
            )
        else:
            raw_schedule = solve(
                scenario, preset=job.preset, time_limit_seconds=budget, enforce_public_bounds=True,
            )
        schedule = coerce_schedule_result(raw_schedule)
        if schedule.status in (SolverStatus.ERROR, SolverStatus.MODEL_INVALID):
            LOG.error("Solver returned %s for %s: %s", schedule.status.value, job.job_id, schedule.diagnostics)
            runtime.work.fail(job, schedule.status.value, "The solver could not evaluate the scenario.", schedule=schedule)
            return
        runtime.jobs.begin_verification(job.job_id, attempt=job.attempts)
        if schedule.status in (SolverStatus.INFEASIBLE, SolverStatus.UNKNOWN):
            if schedule.status is SolverStatus.INFEASIBLE and request.replan is None:
                try:
                    diagnostic = diagnose(scenario, time_limit_seconds=min(3.0, budget))
                    schedule.diagnostics = diagnostic.model_dump(mode="json")
                except Exception:
                    LOG.exception("Resource diagnostics failed for %s", job.job_id)
            runtime.work.finish_without_plan(job, schedule)
            return

        plan_id = f"plan_{job.job_id.removeprefix('job_')}_{job.attempts}"
        report = verify_schedule(scenario, schedule, plan_id, disruption=disruption, previous_schedule=previous)
        if not report.verified:
            runtime.work.fail(
                job, "VERIFICATION_FAILED", "The independent verifier rejected the schedule.",
                schedule=schedule, report=report,
            )
            return
        plan = build_plan(job, scenario, request.scenario_hash, schedule, report, request.replan)
        runtime.results.save_result(
            job_id=job.job_id, plan=plan, schedule=schedule, verification=report, attempt=job.attempts,
        )


def main() -> None:
    logging.basicConfig(level=logging.INFO)
    settings = Settings.from_env()
    stop = Event()
    for signum in (signal.SIGINT, signal.SIGTERM):
        signal.signal(signum, lambda *_: stop.set())
    queue = (
        SqsQueue(
            settings.sqs_queue_url,
            settings.lease_seconds,
            region_name=settings.aws_region,
            endpoint_url=settings.sqs_endpoint_url,
        )
        if settings.queue_mode == "sqs" and settings.sqs_queue_url
        else None
    )
    with open_runtime(settings) as runtime:
        worker = Worker(runtime, queue)
        LOG.info("Optimization worker started in %s mode", settings.queue_mode)
        while not stop.is_set():
            try:
                if not worker.poll_once():
                    stop.wait(0.5 if queue is None else 1.0)
            except Exception:
                LOG.exception("Queue polling failed; retrying")
                stop.wait(3)


if __name__ == "__main__":
    main()
