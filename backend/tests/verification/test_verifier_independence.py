"""Independence tests (task Step 7): prove the verifier establishes validity
on its own — it never imports optimizer code, never trusts the optimizer's
status flag, never consults its diagnostics, and applies the approved
financial conventions from their single authoritative source."""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

from app.schemas import SolverStatus, VerificationVerdict
from app.verification import (
    APPLIED_CONVENTIONS,
    explain_report,
    verify_schedule,
)

from .conftest import make_block, make_config, make_item, make_result, make_scenario

BACKEND_ROOT = Path(__file__).resolve().parents[2]
VERIFICATION_PACKAGE = BACKEND_ROOT / "app" / "verification"

APP_IMPORT_RE = re.compile(r"^\s*(?:from|import)\s+(app\.\S+)")
OPTIMIZER_IMPORT_RE = re.compile(r"^\s*(?:from|import)\s+\S*optimizer")


def _failed_ids(report) -> set[str]:
    return {c.check_id for c in report.checks if not c.passed}


class TestImportBoundary:
    def test_no_optimizer_import_in_any_verification_source(self):
        """Static scan: no verification module may import optimizer code."""
        sources = sorted(VERIFICATION_PACKAGE.glob("*.py"))
        assert sources, "verification package sources not found"
        for py_file in sources:
            source = py_file.read_text(encoding="utf-8")
            assert "app.optimizer" not in source, (
                f"{py_file.name} references app.optimizer"
            )
            for line in source.splitlines():
                assert not OPTIMIZER_IMPORT_RE.match(line), (
                    f"{py_file.name} imports optimizer code: {line.strip()}"
                )

    def test_only_schema_and_convention_imports_allowed(self):
        """Every ``app.*`` import in the package must be either the shared
        Pydantic schemas or the approved financial conventions."""
        for py_file in sorted(VERIFICATION_PACKAGE.glob("*.py")):
            source = py_file.read_text(encoding="utf-8")
            for line in source.splitlines():
                match = APP_IMPORT_RE.match(line)
                if match:
                    module = match.group(1)
                    assert module in ("app.schemas", "app.finance.conventions"), (
                        f"{py_file.name} imports outside the approved boundary: "
                        f"{module}"
                    )

    def test_fresh_interpreter_never_imports_optimizer(self):
        """Runtime proof in a clean interpreter: importing app.verification
        must never pull app.optimizer into sys.modules."""
        code = (
            "import sys\n"
            "import app.verification\n"
            "leaked = [k for k in sys.modules if k.startswith('app.optimizer')]\n"
            "print('LEAK:' + ','.join(leaked) if leaked else 'CLEAN')\n"
        )
        proc = subprocess.run(
            [sys.executable, "-c", code],
            cwd=BACKEND_ROOT,
            capture_output=True,
            text=True,
            timeout=120,
        )
        assert proc.returncode == 0, proc.stderr
        assert proc.stdout.strip() == "CLEAN", proc.stdout


class TestStatusFlagNeverTrusted:
    def test_optimal_status_with_invalid_schedule_rejected(self):
        """The optimizer claims OPTIMAL, but the schedule is invalid — the
        verdict must come from the checks, not the flag."""
        scenario = make_scenario()
        result = make_result(
            [make_item(block_id="BX")], status=SolverStatus.OPTIMAL
        )
        report = verify_schedule(scenario, result, "PLAN_FALSE_OPTIMAL")
        assert report.verdict is VerificationVerdict.REJECTED
        assert report.solver_claimed_status is SolverStatus.OPTIMAL
        assert _failed_ids(report)

    def test_infeasible_status_with_valid_schedule_accepted(self):
        """The optimizer claims INFEASIBLE, but the schedule is valid — the
        verifier still accepts it and records (without trusting) the flag."""
        scenario = make_scenario()
        result = make_result([make_item()], status=SolverStatus.INFEASIBLE)
        report = verify_schedule(scenario, result, "PLAN_FALSE_INFEASIBLE")
        assert report.verdict is VerificationVerdict.ACCEPTED
        assert report.solver_claimed_status is SolverStatus.INFEASIBLE
        assert _failed_ids(report) == set()

    def test_status_changes_do_not_change_the_verification(self):
        """Two results identical except for the status flag verify to the
        same checks, states, and verdict."""
        scenario = make_scenario()
        optimal = verify_schedule(
            scenario,
            make_result([make_item()], status=SolverStatus.OPTIMAL),
            "PLAN_SAME",
        )
        infeasible = verify_schedule(
            scenario,
            make_result([make_item()], status=SolverStatus.INFEASIBLE),
            "PLAN_SAME",
        )
        optimal_dump = optimal.model_dump()
        infeasible_dump = infeasible.model_dump()
        optimal_dump["solver_claimed_status"] = None
        infeasible_dump["solver_claimed_status"] = None
        assert optimal_dump == infeasible_dump


class TestVerdictDerivesExclusivelyFromChecks:
    def test_every_discrepancy_is_a_failed_check_explanation(self):
        scenario = make_scenario(
            blocks=[make_block(configurations=[make_config(total_cost_inr=150_000_000)])]
        )
        report = verify_schedule(
            scenario, make_result([make_item()]), "PLAN_DISCREPANCY"
        )
        assert report.verdict is VerificationVerdict.REJECTED
        failed = [c for c in report.checks if not c.passed]
        assert failed
        for check in failed:
            text = check.explanation or check.message or check.check_id
            assert text in report.discrepancies


class TestConventionsAppliedFromApprovedSource:
    def test_applied_conventions_cite_the_finance_source(self):
        """The verifier applies the finance conventions by reference — the
        registered texts must equal the constants themselves, never copies."""
        import app.finance.conventions as fc

        assert APPLIED_CONVENTIONS["initial_capital_timing"] == fc.INITIAL_CAPITAL_TIMING
        assert APPLIED_CONVENTIONS["revenue_receipt_period"] == fc.REVENUE_RECEIPT_PERIOD
        assert (
            APPLIED_CONVENTIONS["cash_balance_interpretation"]
            == fc.CASH_BALANCE_INTERPRETATION
        )
        assert APPLIED_CONVENTIONS["min_cash_semantics"] == fc.MIN_CASH_SEMANTICS


class TestReproducibilityAndExplainability:
    def test_verification_is_reproducible(self):
        scenario = make_scenario()
        result = make_result([make_item()])
        first = verify_schedule(scenario, result, "PLAN_REPRO")
        second = verify_schedule(scenario, result, "PLAN_REPRO")
        assert first.model_dump() == second.model_dump()

    def test_rejection_explained_in_plain_language(self):
        """A judge must be able to read exactly what went wrong, with actual
        scenario values."""
        scenario = make_scenario(
            blocks=[make_block(configurations=[make_config(total_cost_inr=150_000_000)])]
        )
        report = verify_schedule(
            scenario, make_result([make_item()]), "PLAN_EXPLAIN"
        )
        assert report.verdict is VerificationVerdict.REJECTED
        sentences = explain_report(report)
        assert sentences
        assert any("-50,000,000 INR" in sentence for sentence in sentences)
        assert sentences[-1].startswith(
            f"Schedule 'PLAN_EXPLAIN' for scenario '{scenario.scenario_id}' is REJECTED"
        )
