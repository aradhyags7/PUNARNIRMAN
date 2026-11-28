"""Job schemas (Shrikar-owned): the async optimization job contract.

Exact field set of Mayur's ``frontend/src/services/api.ts`` Job interface:
``{job_id, status, solver_status?, plan_id?, error?}`` — the frontend polls
``GET /api/v1/jobs/{id}`` every 2.5 s until a terminal status and requires
``plan_id`` when ``status=SUCCEEDED``.
"""

from __future__ import annotations

from pydantic import Field, model_validator

from .base import BaseContractModel
from .enums import JobStatus, SolverStatus


class OptimizationJob(BaseContractModel):
    job_id: str = Field(min_length=1)
    status: JobStatus
    solver_status: SolverStatus | None = None
    plan_id: str | None = Field(default=None, min_length=1)
    error: str | None = None

    @model_validator(mode="after")
    def _succeeded_job_has_plan(self) -> "OptimizationJob":
        # Frontend behavior (App.tsx): a SUCCEEDED job without plan_id is
        # treated as a failed job. Enforce the invariant at the contract.
        if self.status is JobStatus.SUCCEEDED and not self.plan_id:
            raise ValueError("SUCCEEDED job must carry a plan_id")
        return self


# Name the frontend uses for this payload (api.ts: interface Job).
Job = OptimizationJob


class JobSubmissionResponse(BaseContractModel):
    """Response of POST /optimize and POST /plans/{id}/replan (frontend shape)."""

    job_id: str = Field(min_length=1)
    status: JobStatus
