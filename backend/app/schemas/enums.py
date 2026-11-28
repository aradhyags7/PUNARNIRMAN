"""Shared enumerations for the contract layer.

Mirrors of the frozen optimizer contract (Aradhya's
``app/optimizer/contracts.py``, schema 1.0) must not change without Aradhya's
approval. JobStatus mirrors the frontend API client (Mayur's
``frontend/src/services/api.ts``). Remaining enums are Shrikar-owned and
grounded in ``contracts/mathematical_model.md``.
"""

from __future__ import annotations

from enum import Enum
from typing import Literal

# --- Mirrors of the frozen optimizer contract (do not change without Aradhya) ---


class LandStatus(str, Enum):
    SCENARIO_APPROVED = "scenario_approved"
    CANDIDATE = "candidate"
    RESTRICTED = "restricted"
    UNKNOWN = "unknown"


class SolverStatus(str, Enum):
    OPTIMAL = "OPTIMAL"
    FEASIBLE = "FEASIBLE"
    INFEASIBLE = "INFEASIBLE"
    UNKNOWN = "UNKNOWN"
    MODEL_INVALID = "MODEL_INVALID"
    ERROR = "ERROR"


PresetName = Literal["economic", "accelerated", "balanced"]

DatasetKind = Literal["observed", "estimated", "synthetic", "mixed"]

# --- Mirrors of the frontend contract (do not change without Mayur) ---


class JobStatus(str, Enum):
    QUEUED = "QUEUED"
    RUNNING = "RUNNING"
    SUCCEEDED = "SUCCEEDED"
    FAILED = "FAILED"


# --- Shrikar-owned additions ---


class VerificationVerdict(str, Enum):
    """Outcome of independent event-replay verification (mathematical_model.md §5)."""

    ACCEPTED = "ACCEPTED"
    REJECTED = "REJECTED"


class ScheduleEventType(str, Enum):
    """Event steps of mathematical_model.md §5 'Event Ordering Within Period t'.

    Used by the independent verifier's replay; order_index within a period
    follows the numbering of §5 (1..9).
    """

    CONSTRUCTION_COMPLETION = "construction_completion"
    CREW_RELEASE = "crew_release"
    HOUSING_CAPACITY_CREDIT = "housing_capacity_credit"
    SALE_REVENUE_CREDIT = "sale_revenue_credit"
    CONSTRUCTION_START = "construction_start"
    HOUSING_ALLOCATION = "housing_allocation"
    EXPENDITURE_DEDUCTION = "expenditure_deduction"
    CREW_RESERVATION = "crew_reservation"
    PERIOD_STATE_RECORD = "period_state_record"


# NOTE (contract disagreement, not resolved here): the frontend's Preset type
# is 'balanced' | 'cost' | 'time' while the frozen optimizer contract only
# accepts PresetName above. Reconciliation requires Mayur + Aradhya; see
# docs/CONTRACT_CHANGE_POLICY.md. This package uses PresetName as-is.
