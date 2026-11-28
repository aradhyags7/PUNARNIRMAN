"""VerificationReport schema (Shrikar-owned).

Grounded in ``contracts/mathematical_model.md``: the independent verifier
replays the raw ``ScheduleResult`` against the scenario using the §5
event-ordering steps and §4 mandatory constraints, then emits this report.
The frontend gates plan rendering on it (Mayur's ``frontend/src/App.tsx``).
"""

from __future__ import annotations

from typing import Literal

from pydantic import Field, model_validator

from .base import BaseContractModel
from .enums import VerificationVerdict


class VerificationCheck(BaseContractModel):
    """One replayed constraint/ordering check.

    ``constraint_ref`` cites the mathematical contract section being checked
    ("4.1", "4.2", "4.3", "4.4", "4.5" or "5").
    """

    check_id: str = Field(min_length=1)
    constraint_ref: str = Field(min_length=1)
    passed: bool
    message: str | None = None


class VerificationReport(BaseContractModel):
    schema_version: Literal["1.0"] = "1.0"
    plan_id: str = Field(min_length=1)
    scenario_id: str = Field(min_length=1)
    verdict: VerificationVerdict
    checks: list[VerificationCheck] = Field(min_length=1)
    discrepancies: list[str] = Field(default_factory=list)

    @model_validator(mode="after")
    def _verdict_matches_checks(self) -> "VerificationReport":
        check_ids = [c.check_id for c in self.checks]
        if len(check_ids) != len(set(check_ids)):
            raise ValueError("Duplicate check_id in verification report")

        failed = [c for c in self.checks if not c.passed]
        if self.verdict is VerificationVerdict.ACCEPTED and failed:
            raise ValueError(
                f"verdict=ACCEPTED but {len(failed)} check(s) failed: "
                + ", ".join(c.check_id for c in failed)
            )
        if self.verdict is VerificationVerdict.REJECTED and not failed:
            raise ValueError("verdict=REJECTED but every check passed")
        return self
