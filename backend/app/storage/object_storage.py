"""Common object-storage interface, portable keys and canonical JSON helpers.

Object keys are stable, human-readable and path-safe:

    scenarios/{scenario_id}/scenario.json
    scenarios/{scenario_id}/assets/{filename}
    datasets/{dataset_id}/{filename}
    results/{job_id}/{plan_id}/schedule.json
    results/{job_id}/{plan_id}/plan.json
    results/{job_id}/{plan_id}/verification.json
    results/{job_id}/{plan_id}/financial_report.json

Large documents live in object storage; SQLite stores only references,
digests, verification status and the small financial summary. This keeps the
database portable and avoids large binary blobs in SQLite.
"""

from __future__ import annotations

import hashlib
import json
import re
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any, Mapping

from .models import ObjectNotFoundError, UnsafeKeyError

# ---------------------------------------------------------------------------
# Serialization helpers
# ---------------------------------------------------------------------------


def canonical_json_str(payload: Any) -> str:
    """Deterministic JSON used for hashing and persisted documents."""
    return json.dumps(
        payload,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        allow_nan=False,
    )


def canonical_json_bytes(payload: Any) -> bytes:
    return canonical_json_str(payload).encode("utf-8")


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


# ---------------------------------------------------------------------------
# Key validation and construction
# ---------------------------------------------------------------------------

_CONTROL_CHARS = re.compile(r"[\x00-\x1f\x7f]")
_WINDOWS_INVALID = set('<>:"|?*\\')
_RESERVED_NAMES = {
    "CON",
    "PRN",
    "AUX",
    "NUL",
    *(f"COM{i}" for i in range(1, 10)),
    *(f"LPT{i}" for i in range(1, 10)),
}


def _validate_segment(segment: str, *, what: str) -> str:
    if not isinstance(segment, str) or not segment:
        raise UnsafeKeyError(f"{what} must be a non-empty string")
    if segment in (".", ".."):
        raise UnsafeKeyError(f"{what} must not be '.' or '..'")
    if segment.startswith("."):
        raise UnsafeKeyError(f"{what} must not start with '.'")
    if segment.endswith((" ", ".")):
        raise UnsafeKeyError(f"{what} must not end with a space or dot")
    if _CONTROL_CHARS.search(segment):
        raise UnsafeKeyError(f"{what} contains a control character")
    if any(ch in _WINDOWS_INVALID for ch in segment):
        raise UnsafeKeyError(f"{what} contains a non-portable character")
    stem = segment.split(".", 1)[0].upper()
    if stem in _RESERVED_NAMES:
        raise UnsafeKeyError(f"{what} uses a reserved device name")
    return segment


def safe_key_segment(value: str) -> str:
    """Validate one path segment (scenario id, job id, plan id, filename)."""
    if isinstance(value, str) and "/" in value:
        raise UnsafeKeyError("object key segment must not contain '/'")
    return _validate_segment(value, what="object key segment")


def normalize_key(key: str) -> str:
    """Validate a relative object key and return it unchanged."""
    if not isinstance(key, str) or not key:
        raise UnsafeKeyError("object key must be a non-empty string")
    if key.startswith("/") or key.endswith("/"):
        raise UnsafeKeyError("object key must be relative and must not end with '/'")
    parts = key.split("/")
    for part in parts:
        _validate_segment(part, what="object key segment")
    return key


def _validate_prefix(prefix: str) -> str:
    if not isinstance(prefix, str):
        raise UnsafeKeyError("prefix must be a string")
    if not prefix:
        return ""
    if prefix.startswith("/") or "\\" in prefix:
        raise UnsafeKeyError("prefix must be a relative '/' separated path")
    parts = prefix.split("/")
    if parts and parts[-1] == "":
        parts = parts[:-1]
    for part in parts:
        _validate_segment(part, what="prefix segment")
    return prefix


def scenario_object_key(scenario_id: str) -> str:
    return f"scenarios/{safe_key_segment(scenario_id)}/scenario.json"


def scenario_asset_key(scenario_id: str, filename: str) -> str:
    return (
        f"scenarios/{safe_key_segment(scenario_id)}/assets/"
        f"{safe_key_segment(filename)}"
    )


def dataset_object_key(dataset_id: str, filename: str) -> str:
    return f"datasets/{safe_key_segment(dataset_id)}/{safe_key_segment(filename)}"


def schedule_object_key(job_id: str, plan_id: str) -> str:
    return f"results/{safe_key_segment(job_id)}/{safe_key_segment(plan_id)}/schedule.json"


def plan_object_key(job_id: str, plan_id: str) -> str:
    return f"results/{safe_key_segment(job_id)}/{safe_key_segment(plan_id)}/plan.json"


def verification_object_key(job_id: str, plan_id: str) -> str:
    return (
        f"results/{safe_key_segment(job_id)}/{safe_key_segment(plan_id)}/"
        "verification.json"
    )


def financial_report_object_key(job_id: str, plan_id: str) -> str:
    return (
        f"results/{safe_key_segment(job_id)}/{safe_key_segment(plan_id)}/"
        "financial_report.json"
    )


# ---------------------------------------------------------------------------
# Adapter interface
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class StoredObject:
    key: str
    size_bytes: int
    content_type: str
    sha256: str | None = None
    etag: str | None = None
    metadata: Mapping[str, str] = field(default_factory=dict)


class ObjectStorage(ABC):
    """Common interface for local filesystem and S3 object storage."""

    @abstractmethod
    def put(
        self,
        key: str,
        data: bytes,
        *,
        content_type: str = "application/octet-stream",
        metadata: Mapping[str, Any] | None = None,
    ) -> StoredObject:
        """Store bytes under ``key`` and return the stored object metadata."""

    @abstractmethod
    def get(self, key: str) -> bytes:
        """Return object bytes or raise :class:`ObjectNotFoundError`."""

    @abstractmethod
    def head(self, key: str) -> StoredObject:
        """Return object metadata or raise :class:`ObjectNotFoundError`."""

    @abstractmethod
    def delete(self, key: str) -> None:
        """Delete an object. Deleting a missing key is a no-op."""

    @abstractmethod
    def list_keys(self, prefix: str = "") -> list[str]:
        """List object keys under ``prefix`` (sorted, prefix stripped)."""

    @abstractmethod
    def presigned_url(
        self,
        key: str,
        *,
        expires_in: int = 900,
        method: str = "get_object",
    ) -> str:
        """Return a short-lived direct-access URL, if the adapter supports it."""

    # -- shared convenience ------------------------------------------------

    # Familiar boto3-style aliases; the canonical interface is put/get/head.
    def put_object(
        self,
        key: str,
        data: bytes,
        *,
        content_type: str = "application/octet-stream",
        metadata: Mapping[str, Any] | None = None,
    ) -> StoredObject:
        return self.put(
            key, data, content_type=content_type, metadata=metadata
        )

    def get_object(self, key: str) -> bytes:
        return self.get(key)

    def head_object(self, key: str) -> StoredObject:
        return self.head(key)

    def delete_object(self, key: str) -> None:
        return self.delete(key)

    def list_objects(self, prefix: str = "") -> list[str]:
        return self.list_keys(prefix)

    def exists(self, key: str) -> bool:
        try:
            self.head(key)
        except ObjectNotFoundError:
            return False
        return True

    def put_json(
        self,
        key: str,
        payload: Any,
        *,
        metadata: Mapping[str, Any] | None = None,
    ) -> StoredObject:
        return self.put(
            key,
            canonical_json_bytes(payload),
            content_type="application/json",
            metadata=metadata,
        )

    def get_json(self, key: str) -> Any:
        return json.loads(self.get(key).decode("utf-8"))

    @staticmethod
    def _metadata_with_digest(
        metadata: Mapping[str, Any] | None,
        digest: str,
    ) -> dict[str, str]:
        merged = {str(k): str(v) for k, v in (metadata or {}).items()}
        merged["sha256"] = digest
        return merged


def is_not_found_error(exc: BaseException) -> bool:
    """Best-effort detection of S3 ``NoSuchKey``/404 without importing botocore."""
    response = getattr(exc, "response", None)
    if isinstance(response, Mapping):
        code = str(response.get("Error", {}).get("Code", ""))
        if code in {"404", "NoSuchKey", "NotFound"}:
            return True
    return exc.__class__.__name__ in {"NoSuchKey", "NotFound"}


__all__ = [
    "ObjectStorage",
    "StoredObject",
    "canonical_json_str",
    "canonical_json_bytes",
    "sha256_hex",
    "normalize_key",
    "safe_key_segment",
    "scenario_object_key",
    "scenario_asset_key",
    "dataset_object_key",
    "schedule_object_key",
    "plan_object_key",
    "verification_object_key",
    "financial_report_object_key",
    "is_not_found_error",
]
