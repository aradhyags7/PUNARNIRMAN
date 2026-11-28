"""Independent schedule verification engine (Shrikar-owned).

Establishes whether a proposed redevelopment schedule is valid, WITHOUT
trusting the optimizer: the frozen ``ScheduleResult`` carries only schedule
items, so the verifier reconstructs every consequence itself —

    schedule items  --event_parser-->  §5 event stream
    event stream    --replay------->  period states (housing, crews, cash)
    event stream    --checks------->  §4/§5 constraint checks
    checks          --verifier----->  VerificationReport (ACCEPTED/REJECTED)

Import boundary (non-negotiable): this package imports only shared Pydantic
schemas (``app.schemas``), the approved financial timing conventions
(``app.finance.conventions``), and shared constants. It never imports
optimizer constraint-construction code, feasibility shortcuts, internal
validation results, or optimizer calculations.
"""

from .checks import run_checks, scenario_identity_check
from .diagnostics import explain_report, format_housing
from .event_parser import CANONICAL_EVENT_ORDER, parse_schedule_result
from .invariants import (
    APPLIED_CONVENTIONS,
    MISSING_MODEL_CONVENTIONS,
    active_crews_by_period,
    capacity_by_period,
    cash_trajectory,
    displaced_by_period,
)
from .replay import replay_events, replay_schedule
from .verifier import build_financial_summary, verify_schedule

__all__ = [
    # event reconstruction (Step 1)
    "CANONICAL_EVENT_ORDER",
    "parse_schedule_result",
    # period replay (Step 2)
    "replay_schedule",
    "replay_events",
    # independent validation (Step 3)
    "run_checks",
    "scenario_identity_check",
    # verification report (Step 4)
    "verify_schedule",
    "build_financial_summary",
    # failure diagnostics (Step 5)
    "explain_report",
    "format_housing",
    # shared constants / conventions
    "APPLIED_CONVENTIONS",
    "MISSING_MODEL_CONVENTIONS",
    # §4 reconstructions (testable, independent of the replay)
    "displaced_by_period",
    "capacity_by_period",
    "active_crews_by_period",
    "cash_trajectory",
]
