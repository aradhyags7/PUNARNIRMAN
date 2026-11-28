"""Canonical shared contract schemas for PUNARNIRMAN (Shrikar-owned).

Single source of truth for the wire contracts between the FastAPI layer,
the frontend, and the optimizer:

- ``scenario.py``    — Scenario + block/provenance models (exact mirror of the
  frozen optimizer contract, schema 1.0).
- ``schedule.py``    — raw ``ScheduleResult`` (frozen mirror) + replay
  ``ScheduleEvent`` (§5 of contracts/mathematical_model.md).
- ``optimization.py``— ``OptimizationRequest``/``ScenarioOverrides`` (frontend
  POST /optimize body) and ``ReplanRequest`` (frozen mirror).
- ``verification.py``— ``VerificationReport`` (frontend rendering gate).
- ``finance.py``     — ``PlanResult``, ``PlanMetrics``, ``PeriodState``.
- ``job.py``         — ``OptimizationJob``/``Job`` + ``JobSubmissionResponse``.
- ``api.py``         — health, scenario summaries, error envelope.
- ``export.py``      — reproducible JSON Schema export (see json_schema/).

Import rule: other modules must import models from this package, never from
``app.optimizer.contracts`` directly, so validation stays canonical.
"""

from .api import ErrorDetail, ErrorResponse, HealthResponse, ScenarioSummary
from .base import SCHEMA_VERSION, BaseContractModel, coerce
from .enums import (
    DatasetKind,
    JobStatus,
    LandStatus,
    PresetName,
    ScheduleEventType,
    SolverStatus,
    VerificationVerdict,
)
from .finance import PeriodState, PlanMetrics, PlanResult
from .job import Job, JobSubmissionResponse, OptimizationJob
from .optimization import (
    CostIncreaseDisruption,
    OptimizationRequest,
    ReplanRequest,
    ScenarioOverrides,
    coerce_replan_request,
)
from .schedule import (
    DiagnosticsResult,
    ScheduleEvent,
    ScheduleItem,
    ScheduleResult,
    coerce_schedule_result,
)
from .scenario import (
    HOUSING_CATEGORIES,
    MAX_CONFIGS_PER_BLOCK,
    MAX_HORIZON_PERIODS,
    MAX_PUBLIC_SOLVE_SECONDS,
    MAX_REDEVELOPMENT_BLOCKS,
    Block,
    BlockConfiguration,
    FinancePolicy,
    HousingCounts,
    ProvenanceRecord,
    Scenario,
    coerce_scenario,
)
from .verification import (
    FinancialVerificationSummary,
    VerificationCheck,
    VerificationReport,
)

__all__ = [
    # base
    "SCHEMA_VERSION",
    "BaseContractModel",
    "coerce",
    # enums
    "DatasetKind",
    "JobStatus",
    "LandStatus",
    "PresetName",
    "ScheduleEventType",
    "SolverStatus",
    "VerificationVerdict",
    # scenario
    "HOUSING_CATEGORIES",
    "MAX_CONFIGS_PER_BLOCK",
    "MAX_HORIZON_PERIODS",
    "MAX_PUBLIC_SOLVE_SECONDS",
    "MAX_REDEVELOPMENT_BLOCKS",
    "Block",
    "BlockConfiguration",
    "FinancePolicy",
    "HousingCounts",
    "ProvenanceRecord",
    "Scenario",
    "coerce_scenario",
    # schedule
    "DiagnosticsResult",
    "ScheduleEvent",
    "ScheduleItem",
    "ScheduleResult",
    "coerce_schedule_result",
    # optimization
    "CostIncreaseDisruption",
    "OptimizationRequest",
    "ReplanRequest",
    "ScenarioOverrides",
    "coerce_replan_request",
    # verification
    "FinancialVerificationSummary",
    "VerificationCheck",
    "VerificationReport",
    # finance
    "PeriodState",
    "PlanMetrics",
    "PlanResult",
    # job
    "Job",
    "JobSubmissionResponse",
    "OptimizationJob",
    # api
    "ErrorDetail",
    "ErrorResponse",
    "HealthResponse",
    "ScenarioSummary",
]
