"""Local filesystem object storage for development, tests and CI.

Objects are written atomically (temp file + ``os.replace``) and accompanied by
a sidecar metadata document under ``<root>/.metadata/``. The adapter supports
the full common interface except presigned URLs, which have no local
equivalent and raise :class:`PresignNotSupportedError`.

This adapter is intentionally AWS-free: the same storage layer runs with no
credentials, no network and no boto3 installed.
"""

from __future__ import annotations

import json
import os
import threading
import uuid
from pathlib import Path
from typing import Any, Mapping

from .models import ObjectNotFoundError, PresignNotSupportedError, StorageError, utc_now_iso
from .object_storage import (
    ObjectStorage,
    StoredObject,
    _validate_prefix,
    normalize_key,
    sha256_hex,
)

_METADATA_DIR = ".metadata"


class LocalObjectStorage(ObjectStorage):
    """Store objects under a local root directory."""

    def __init__(self, root: str | Path) -> None:
        self._root = Path(root).expanduser().resolve()
        self._root.mkdir(parents=True, exist_ok=True)
        self._metadata_dir = self._root / _METADATA_DIR
        self._metadata_dir.mkdir(parents=True, exist_ok=True)
        # Windows rejects concurrent os.replace() onto the same target.
        self._lock = threading.RLock()

    @property
    def root(self) -> Path:
        return self._root

    # -- paths ------------------------------------------------------------

    def _path(self, key: str) -> Path:
        normalized = normalize_key(key)
        candidate = (self._root / Path(*normalized.split("/"))).resolve()
        if not candidate.is_relative_to(self._root):
            raise StorageError(f"object key escapes storage root: {key!r}")
        return candidate

    def _meta_path(self, key: str) -> Path:
        return self._metadata_dir / f"{sha256_hex(key.encode('utf-8'))}.json"

    def _read_meta(self, key: str) -> dict[str, Any]:
        path = self._meta_path(key)
        if not path.is_file():
            return {}
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        return payload if isinstance(payload, dict) else {}

    def _write_meta(self, key: str, payload: dict[str, Any]) -> None:
        target = self._meta_path(key)
        temp = target.with_name(f".{target.name}.{uuid.uuid4().hex}.tmp")
        temp.write_text(
            json.dumps(payload, sort_keys=True, ensure_ascii=False),
            encoding="utf-8",
        )
        os.replace(temp, target)

    # -- interface --------------------------------------------------------

    def put(
        self,
        key: str,
        data: bytes,
        *,
        content_type: str = "application/octet-stream",
        metadata: Mapping[str, Any] | None = None,
    ) -> StoredObject:
        if not isinstance(data, (bytes, bytearray, memoryview)):
            raise TypeError("object data must be bytes-like")
        with self._lock:
            return self._put_locked(
                key, bytes(data), content_type=content_type, metadata=metadata
            )

    def _put_locked(
        self,
        key: str,
        payload: bytes,
        *,
        content_type: str,
        metadata: Mapping[str, Any] | None,
    ) -> StoredObject:
        normalized = normalize_key(key)
        digest = sha256_hex(payload)
        merged = self._metadata_with_digest(metadata, digest)

        target = self._path(normalized)
        target.parent.mkdir(parents=True, exist_ok=True)
        temp = target.with_name(f".{target.name}.{uuid.uuid4().hex}.tmp")
        try:
            temp.write_bytes(payload)
            os.replace(temp, target)
        finally:
            temp.unlink(missing_ok=True)

        self._write_meta(
            normalized,
            {
                "key": normalized,
                "size_bytes": len(payload),
                "content_type": content_type,
                "sha256": digest,
                "etag": digest,
                "metadata": merged,
                "created_at": utc_now_iso(),
            },
        )
        return StoredObject(
            key=normalized,
            size_bytes=len(payload),
            content_type=content_type,
            sha256=digest,
            etag=digest,
            metadata=merged,
        )

    def get(self, key: str) -> bytes:
        with self._lock:
            path = self._path(key)
            if not path.is_file():
                raise ObjectNotFoundError(f"object not found: {key}")
            return path.read_bytes()

    def head(self, key: str) -> StoredObject:
        with self._lock:
            normalized = normalize_key(key)
            path = self._path(normalized)
            if not path.is_file():
                raise ObjectNotFoundError(f"object not found: {normalized}")
            stat = path.stat()
            meta = self._read_meta(normalized)
            return StoredObject(
                key=normalized,
                size_bytes=stat.st_size,
                content_type=str(
                    meta.get("content_type", "application/octet-stream")
                ),
                sha256=meta.get("sha256"),
                etag=meta.get("etag"),
                metadata=dict(meta.get("metadata") or {}),
            )

    def delete(self, key: str) -> None:
        with self._lock:
            normalized = normalize_key(key)
            path = self._path(normalized)
            path.unlink(missing_ok=True)
            self._meta_path(normalized).unlink(missing_ok=True)
            self._prune_empty_dirs(path.parent)

    def _prune_empty_dirs(self, directory: Path) -> None:
        current = directory
        while current != self._root and current.is_relative_to(self._root):
            try:
                current.rmdir()
            except OSError:
                break
            current = current.parent

    def list_keys(self, prefix: str = "") -> list[str]:
        _validate_prefix(prefix)
        keys: list[str] = []
        for dirpath, dirnames, filenames in os.walk(self._root):
            dirnames[:] = [name for name in dirnames if name != _METADATA_DIR]
            base = Path(dirpath)
            for filename in filenames:
                relative = (base / filename).relative_to(self._root).as_posix()
                if relative.startswith(prefix):
                    keys.append(relative)
        return sorted(keys)

    def presigned_url(
        self,
        key: str,
        *,
        expires_in: int = 900,
        method: str = "get_object",
    ) -> str:
        raise PresignNotSupportedError(
            "the local filesystem adapter cannot issue presigned URLs; "
            "use S3ObjectStorage when direct browser access is required"
        )


# Friendly alias matching the module name.
LocalStorage = LocalObjectStorage

__all__ = ["LocalObjectStorage", "LocalStorage"]
