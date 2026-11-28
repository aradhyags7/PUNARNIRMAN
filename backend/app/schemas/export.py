"""Reproducible JSON Schema export for every shared contract model.

Generates one self-contained JSON Schema file per model into
``backend/app/schemas/json_schema/`` plus an ``index.json`` manifest. Output
is deterministic: sorted keys, fixed indentation, no timestamps. The
generated artifacts are version-controlled; regenerate after any schema
change and commit them (see docs/CONTRACT_CHANGE_POLICY.md).

Usage (from ``backend/``):

    python -m app.schemas.export                  # (re)generate artifacts
    python -m app.schemas.export --check          # verify committed artifacts are current
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import tempfile
from pathlib import Path
from typing import Any

from pydantic import __version__ as PYDANTIC_VERSION

from .api import ErrorResponse, HealthResponse, ScenarioSummary
from .base import SCHEMA_VERSION
from .finance import PeriodState, PlanMetrics, PlanResult
from .job import JobSubmissionResponse, OptimizationJob
from .optimization import OptimizationRequest, ReplanRequest
from .schedule import ScheduleEvent, ScheduleResult
from .scenario import Scenario
from .verification import (
    FinancialVerificationSummary,
    VerificationCheck,
    VerificationReport,
)

# (file name, model class) — one artifact per shared contract.
EXPORTS: list[tuple[str, type]] = [
    ("scenario.json", Scenario),
    ("optimization_request.json", OptimizationRequest),
    ("replan_request.json", ReplanRequest),
    ("schedule_result.json", ScheduleResult),
    ("schedule_event.json", ScheduleEvent),
    ("period_state.json", PeriodState),
    ("plan_metrics.json", PlanMetrics),
    ("plan_result.json", PlanResult),
    ("verification_report.json", VerificationReport),
    ("verification_check.json", VerificationCheck),
    ("financial_verification_summary.json", FinancialVerificationSummary),
    ("optimization_job.json", OptimizationJob),
    ("job_submission_response.json", JobSubmissionResponse),
    ("health_response.json", HealthResponse),
    ("scenario_summary.json", ScenarioSummary),
    ("error_response.json", ErrorResponse),
]

DEFAULT_OUTPUT_DIR: Path = Path(__file__).resolve().parent / "json_schema"
INDEX_FILE: str = "index.json"
JSON_SCHEMA_DIALECT: str = "https://json-schema.org/draft/2020-12/schema"


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _serialize(schema: dict[str, Any]) -> bytes:
    return json.dumps(schema, indent=2, sort_keys=True).encode("utf-8") + b"\n"


def generate(output_dir: Path) -> list[Path]:
    """Write every exported schema plus index.json; return the paths written."""
    output_dir.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []
    entries: list[dict[str, str]] = []

    for filename, model in EXPORTS:
        schema = model.model_json_schema(ref_template="#/$defs/{model}")
        # pydantic omits the dialect keyword; add it so artifacts are
        # self-describing JSON Schema documents.
        schema.setdefault("$schema", JSON_SCHEMA_DIALECT)
        payload = _serialize(schema)
        path = output_dir / filename
        path.write_bytes(payload)
        written.append(path)
        entries.append(
            {
                "name": model.__name__,
                "file": filename,
                "sha256": _sha256(payload),
            }
        )

    entries.sort(key=lambda entry: entry["name"])
    index = {
        "schema_version": SCHEMA_VERSION,
        "pydantic_version": PYDANTIC_VERSION,
        "models": entries,
    }
    index_path = output_dir / INDEX_FILE
    index_path.write_bytes(_serialize(index))
    written.append(index_path)
    return written


def check(output_dir: Path) -> list[str]:
    """Compare committed artifacts against a fresh generation.

    Returns a list of mismatches (empty when committed artifacts are
    byte-identical to a fresh generation).
    """
    mismatches: list[str] = []
    with tempfile.TemporaryDirectory() as tmp:
        fresh_dir = Path(tmp)
        generate(fresh_dir)
        expected_files = {p.name for p in fresh_dir.iterdir()}
        committed_files = {p.name for p in output_dir.iterdir()} if output_dir.exists() else set()
        for name in sorted(expected_files | committed_files):
            fresh = fresh_dir / name
            committed = output_dir / name
            if not committed.exists():
                mismatches.append(f"{name}: missing (not committed)")
            elif not fresh.exists():
                mismatches.append(f"{name}: unexpected committed file")
            elif fresh.read_bytes() != committed.read_bytes():
                mismatches.append(f"{name}: out of date (regenerate)")
    return mismatches


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=DEFAULT_OUTPUT_DIR,
        help="Directory for generated JSON Schema artifacts",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Verify committed artifacts match a fresh generation (exit 1 on mismatch)",
    )
    args = parser.parse_args(argv)

    if args.check:
        mismatches = check(args.output_dir)
        if mismatches:
            for mismatch in mismatches:
                print(f"MISMATCH {mismatch}", file=sys.stderr)
            return 1
        print(f"OK: {args.output_dir} matches a fresh generation")
        return 0

    written = generate(args.output_dir)
    for path in written:
        print(f"WROTE {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
