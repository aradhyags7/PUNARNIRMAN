"""Scenario and dataset-reference persistence.

Scenarios are immutable: saving the same ``scenario_id`` with identical
canonical content is idempotent, while different content raises
:class:`ScenarioConflictError`. Jobs reference scenarios by id, so silently
replacing a scenario would corrupt historical plans.

The full canonical Scenario document is stored as JSON in SQLite (it is small:
bounded by the optimizer contract's 25 blocks / 32 periods). Large geospatial
datasets live in object storage; only their key, digest and metadata are
registered here.
"""

from __future__ import annotations

import json
import sqlite3
from typing import Any, Mapping

from app.schemas import Scenario, coerce_scenario

from ..database import Database
from ..models import (
    DatasetConflictError,
    DatasetNotFoundError,
    DatasetRecord,
    ScenarioConflictError,
    ScenarioNotFoundError,
    ScenarioRecord,
    utc_now_iso,
)
from ..object_storage import canonical_json_str, normalize_key, sha256_hex


class ScenarioRepository:
    """Create/read immutable scenarios and register dataset references."""

    def __init__(self, database: Database) -> None:
        self._db = database
        database.ensure_initialized()

    # -- scenarios --------------------------------------------------------

    def save(
        self,
        scenario: Scenario | Mapping[str, Any] | Any,
        *,
        dataset_id: str | None = None,
    ) -> tuple[ScenarioRecord, bool]:
        """Persist a scenario; returns ``(record, created)``.

        Re-saving identical content is idempotent. A changed document for an
        existing id is rejected. An optional dataset reference may be attached
        once, but never replaced.
        """
        model = coerce_scenario(scenario)
        content_json = canonical_json_str(model.model_dump(mode="json"))
        digest = sha256_hex(content_json.encode("utf-8"))
        if dataset_id is not None and (
            not isinstance(dataset_id, str) or not dataset_id.strip()
        ):
            raise ValueError("dataset_id must be a non-empty string")

        now = utc_now_iso()
        with self._db.transaction() as conn:
            row = conn.execute(
                "SELECT * FROM scenarios WHERE scenario_id = ?",
                (model.scenario_id,),
            ).fetchone()

            if row is not None:
                record = self._row_to_record(row)
                if record.content_sha256 != digest:
                    raise ScenarioConflictError(
                        f"scenario {model.scenario_id!r} already exists with "
                        "different content; scenarios are immutable"
                    )
                if dataset_id is None or record.dataset_id == dataset_id:
                    return record, False
                if record.dataset_id is not None:
                    raise ScenarioConflictError(
                        f"scenario {model.scenario_id!r} already references "
                        f"dataset {record.dataset_id!r}"
                    )
                self._require_dataset(conn, dataset_id)
                conn.execute(
                    "UPDATE scenarios SET dataset_id = ?, updated_at = ? "
                    "WHERE scenario_id = ?",
                    (dataset_id, now, model.scenario_id),
                )
                return self.get_required(model.scenario_id), False

            if dataset_id is not None:
                self._require_dataset(conn, dataset_id)

            try:
                conn.execute(
                    """
                    INSERT INTO scenarios (
                        scenario_id, name, dataset_kind, schema_version,
                        content_json, content_sha256, dataset_id,
                        created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        model.scenario_id,
                        model.name,
                        model.dataset_kind,
                        model.schema_version,
                        content_json,
                        digest,
                        dataset_id,
                        now,
                        now,
                    ),
                )
            except sqlite3.IntegrityError as exc:  # pragma: no cover - race
                raise ScenarioConflictError(
                    f"could not persist scenario {model.scenario_id!r}: {exc}"
                ) from exc

        return self.get_required(model.scenario_id), True

    def get(self, scenario_id: str) -> ScenarioRecord | None:
        row = self._db.query_one(
            "SELECT * FROM scenarios WHERE scenario_id = ?", (scenario_id,)
        )
        return self._row_to_record(row) if row is not None else None

    def get_required(self, scenario_id: str) -> ScenarioRecord:
        record = self.get(scenario_id)
        if record is None:
            raise ScenarioNotFoundError(f"scenario not found: {scenario_id}")
        return record

    def load(self, scenario_id: str) -> Scenario | None:
        row = self._db.query_one(
            "SELECT content_json FROM scenarios WHERE scenario_id = ?",
            (scenario_id,),
        )
        if row is None:
            return None
        return Scenario.model_validate_json(row["content_json"])

    def load_required(self, scenario_id: str) -> Scenario:
        scenario = self.load(scenario_id)
        if scenario is None:
            raise ScenarioNotFoundError(f"scenario not found: {scenario_id}")
        return scenario

    def list(self, *, limit: int = 100, offset: int = 0) -> list[ScenarioRecord]:
        limit = self._validate_limit(limit)
        if offset < 0:
            raise ValueError("offset must be >= 0")
        rows = self._db.query_all(
            "SELECT * FROM scenarios ORDER BY created_at, scenario_id "
            "LIMIT ? OFFSET ?",
            (limit, offset),
        )
        return [self._row_to_record(row) for row in rows]

    def exists(self, scenario_id: str) -> bool:
        return self._db.scalar(
            "SELECT 1 FROM scenarios WHERE scenario_id = ?", (scenario_id,)
        ) is not None

    def count(self) -> int:
        return int(self._db.scalar("SELECT COUNT(*) FROM scenarios") or 0)

    # -- datasets ---------------------------------------------------------

    def register_dataset(
        self,
        dataset_id: str,
        *,
        kind: str,
        object_key: str,
        content_sha256: str,
        size_bytes: int,
        metadata: Mapping[str, Any] | None = None,
    ) -> tuple[DatasetRecord, bool]:
        """Register an object-storage dataset reference idempotently."""
        if not isinstance(dataset_id, str) or not dataset_id.strip():
            raise ValueError("dataset_id must be a non-empty string")
        if not isinstance(kind, str) or not kind.strip():
            raise ValueError("kind must be a non-empty string")
        if not isinstance(content_sha256, str) or not content_sha256.strip():
            raise ValueError("content_sha256 must be a non-empty string")
        if not isinstance(size_bytes, int) or isinstance(size_bytes, bool) or size_bytes < 0:
            raise ValueError("size_bytes must be a non-negative integer")
        normalized_key = normalize_key(object_key)
        metadata_json = canonical_json_str(dict(metadata)) if metadata else None
        now = utc_now_iso()

        with self._db.transaction() as conn:
            row = conn.execute(
                "SELECT * FROM datasets WHERE dataset_id = ?", (dataset_id,)
            ).fetchone()
            if row is not None:
                record = self._row_to_dataset(row)
                if (
                    record.kind != kind
                    or record.object_key != normalized_key
                    or record.content_sha256 != content_sha256
                    or record.size_bytes != size_bytes
                    or self._metadata_json(record) != metadata_json
                ):
                    raise DatasetConflictError(
                        f"dataset {dataset_id!r} already exists with different "
                        "content; dataset references are immutable"
                    )
                return record, False

            try:
                conn.execute(
                    """
                    INSERT INTO datasets (
                        dataset_id, kind, object_key, content_sha256,
                        size_bytes, metadata_json, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        dataset_id,
                        kind,
                        normalized_key,
                        content_sha256,
                        size_bytes,
                        metadata_json,
                        now,
                    ),
                )
            except sqlite3.IntegrityError as exc:
                raise DatasetConflictError(
                    f"could not register dataset {dataset_id!r}: {exc}"
                ) from exc

        return self.get_dataset_required(dataset_id), True

    def get_dataset(self, dataset_id: str) -> DatasetRecord | None:
        row = self._db.query_one(
            "SELECT * FROM datasets WHERE dataset_id = ?", (dataset_id,)
        )
        return self._row_to_dataset(row) if row is not None else None

    def get_dataset_required(self, dataset_id: str) -> DatasetRecord:
        record = self.get_dataset(dataset_id)
        if record is None:
            raise DatasetNotFoundError(f"dataset not found: {dataset_id}")
        return record

    def list_datasets(
        self, *, kind: str | None = None, limit: int = 100, offset: int = 0
    ) -> list[DatasetRecord]:
        limit = self._validate_limit(limit)
        if offset < 0:
            raise ValueError("offset must be >= 0")
        if kind is None:
            rows = self._db.query_all(
                "SELECT * FROM datasets ORDER BY created_at, dataset_id "
                "LIMIT ? OFFSET ?",
                (limit, offset),
            )
        else:
            rows = self._db.query_all(
                "SELECT * FROM datasets WHERE kind = ? "
                "ORDER BY created_at, dataset_id LIMIT ? OFFSET ?",
                (kind, limit, offset),
            )
        return [self._row_to_dataset(row) for row in rows]

    # -- internals --------------------------------------------------------

    def _require_dataset(self, conn: sqlite3.Connection, dataset_id: str) -> None:
        row = conn.execute(
            "SELECT 1 FROM datasets WHERE dataset_id = ?", (dataset_id,)
        ).fetchone()
        if row is None:
            raise DatasetNotFoundError(f"dataset not found: {dataset_id}")

    def _row_to_record(self, row: sqlite3.Row) -> ScenarioRecord:
        return ScenarioRecord(
            scenario_id=row["scenario_id"],
            name=row["name"],
            dataset_kind=row["dataset_kind"],
            schema_version=row["schema_version"],
            content_sha256=row["content_sha256"],
            dataset_id=row["dataset_id"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )

    @staticmethod
    def _row_to_dataset(row: sqlite3.Row) -> DatasetRecord:
        metadata_json = row["metadata_json"]
        metadata = json.loads(metadata_json) if metadata_json else None
        return DatasetRecord(
            dataset_id=row["dataset_id"],
            kind=row["kind"],
            object_key=row["object_key"],
            content_sha256=row["content_sha256"],
            size_bytes=row["size_bytes"],
            metadata=metadata,
            created_at=row["created_at"],
        )

    @staticmethod
    def _metadata_json(record: DatasetRecord) -> str | None:
        return canonical_json_str(record.metadata) if record.metadata else None

    @staticmethod
    def _validate_limit(limit: int) -> int:
        if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 1000:
            raise ValueError("limit must be an integer between 1 and 1000")
        return limit
