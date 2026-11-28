"""API request/response models (Shrikar-owned).

Exact shapes of Mayur's ``frontend/src/services/api.ts`` and App.tsx:

- ``GET /api/v1/health``       -> HealthResponse (demo script requires a real
  ``queue_mode`` value; the queue technology is UNRESOLVED — see the audit
  §16 item 1 and docs/CONTRACT_CHANGE_POLICY.md)
- ``GET /api/v1/scenarios``    -> list[ScenarioSummary]
- error envelope (ApiError)   -> ``{"error": {"message": ...}}``
"""

from __future__ import annotations

from pydantic import Field

from .base import BaseContractModel, SCHEMA_VERSION
from .enums import DatasetKind


class HealthResponse(BaseContractModel):
    status: str = "ok"
    schema_version: str = SCHEMA_VERSION
    # Required with no default: the API phase must state the queue mode
    # explicitly instead of silently hard-coding the unresolved decision.
    queue_mode: str


class ScenarioSummary(BaseContractModel):
    scenario_id: str = Field(min_length=1)
    name: str = Field(min_length=1)
    dataset_kind: DatasetKind | None = None


class ErrorDetail(BaseContractModel):
    message: str = Field(min_length=1)


class ErrorResponse(BaseContractModel):
    error: ErrorDetail
