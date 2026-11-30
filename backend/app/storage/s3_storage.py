"""S3 object storage adapter for private buckets.

Security posture
----------------
- Credentials come exclusively from the standard AWS chain (IAM task/instance
  role, environment, profile). This module never accepts, stores, logs or
  returns access keys, and no credential is ever exposed to the frontend.
- Buckets are assumed private: no ``ACL`` is ever sent on writes.
- Objects are encrypted server-side (AES-256 by default).
- Direct access, when required, uses short-lived presigned URLs (default
  15 minutes, hard-capped at one hour).
- Configuration is environment-based; see :meth:`S3ObjectStorage.from_env`.

boto3 is imported lazily so local development and the test suite run without
AWS dependencies. Tests inject a fake client with the same surface.
"""

from __future__ import annotations

import os
import re
from typing import Any, Mapping

from .models import (
    ObjectNotFoundError,
    StorageConfigurationError,
)
from .object_storage import (
    ObjectStorage,
    StoredObject,
    _validate_prefix,
    is_not_found_error,
    normalize_key,
    sha256_hex,
)

_METADATA_KEY = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
_MAX_PRESIGN_SECONDS = 3600
_ALLOWED_PRESIGN_METHODS = frozenset({"get_object", "put_object"})


class S3ObjectStorage(ObjectStorage):
    """Object storage backed by a private S3 bucket."""

    def __init__(
        self,
        bucket: str,
        *,
        client: Any | None = None,
        prefix: str = "",
        region_name: str | None = None,
        endpoint_url: str | None = None,
        server_side_encryption: str | None = "AES256",
    ) -> None:
        if not bucket or not str(bucket).strip():
            raise StorageConfigurationError("S3 bucket name is required")
        _validate_prefix(prefix)
        self.bucket = str(bucket).strip()
        self.prefix = prefix.strip("/")
        self._client = client
        self._region_name = region_name
        self._endpoint_url = endpoint_url
        self._server_side_encryption = server_side_encryption

    @classmethod
    def from_env(
        cls,
        env: Mapping[str, str] | None = None,
        *,
        client: Any | None = None,
    ) -> "S3ObjectStorage":
        """Build from environment variables; credentials stay in the AWS chain.

        Recognised variables:
        ``PUNARNIRMAN_S3_BUCKET`` / ``S3_BUCKET`` (required),
        ``PUNARNIRMAN_S3_PREFIX`` / ``S3_KEY_PREFIX``,
        ``AWS_REGION`` / ``AWS_DEFAULT_REGION``,
        ``PUNARNIRMAN_S3_ENDPOINT_URL`` / ``S3_ENDPOINT_URL`` (LocalStack).
        """
        values = os.environ if env is None else env
        bucket = (
            values.get("PUNARNIRMAN_S3_BUCKET")
            or values.get("S3_BUCKET")
            or values.get("S3_BUCKET_NAME")
            or values.get("AWS_S3_BUCKET")
        )
        if not bucket:
            raise StorageConfigurationError(
                "S3 bucket is not configured: set PUNARNIRMAN_S3_BUCKET "
                "(or S3_BUCKET / S3_BUCKET_NAME / AWS_S3_BUCKET)"
            )
        prefix_raw = (
            values.get("PUNARNIRMAN_S3_PREFIX")
            if "PUNARNIRMAN_S3_PREFIX" in values
            else (
                values.get("S3_KEY_PREFIX")
                if "S3_KEY_PREFIX" in values
                else values.get("S3_PREFIX")
            )
        )
        prefix = "backend" if prefix_raw is None else prefix_raw
        return cls(
            bucket,
            client=client,
            prefix=prefix,
            region_name=values.get("AWS_REGION") or values.get("AWS_DEFAULT_REGION"),
            endpoint_url=(
                values.get("PUNARNIRMAN_S3_ENDPOINT_URL")
                or values.get("S3_ENDPOINT_URL")
            ),
        )

    # -- client -----------------------------------------------------------

    @property
    def client(self) -> Any:
        if self._client is None:
            try:
                import boto3  # type: ignore[import-not-found]
            except ImportError as exc:  # pragma: no cover - depends on env
                raise StorageConfigurationError(
                    "boto3 is required for S3ObjectStorage; install it or inject a client"
                ) from exc
            self._client = boto3.client(
                "s3",
                region_name=self._region_name,
                endpoint_url=self._endpoint_url,
            )
        return self._client

    # -- key handling -----------------------------------------------------

    def _full_key(self, key: str) -> str:
        normalized = normalize_key(key)
        return f"{self.prefix}/{normalized}" if self.prefix else normalized

    def _full_prefix(self, prefix: str) -> str:
        _validate_prefix(prefix)
        if prefix:
            return f"{self.prefix}/{prefix}" if self.prefix else prefix
        return f"{self.prefix}/" if self.prefix else ""

    def _strip_prefix(self, key: str) -> str:
        if self.prefix:
            marker = self.prefix + "/"
            if key.startswith(marker):
                return key[len(marker) :]
        return key

    @staticmethod
    def _encode_metadata(metadata: Mapping[str, Any]) -> dict[str, str]:
        encoded: dict[str, str] = {}
        for raw_key, raw_value in metadata.items():
            key = str(raw_key).lower()
            if not _METADATA_KEY.match(key):
                raise StorageConfigurationError(
                    f"invalid S3 metadata key {raw_key!r}; use lowercase "
                    "letters, digits, '-' or '_'"
                )
            value = str(raw_value)
            if not value.isascii():
                raise StorageConfigurationError(
                    f"S3 metadata value for {raw_key!r} must be ASCII"
                )
            encoded[key] = value
        return encoded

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
        payload = bytes(data)
        normalized = normalize_key(key)
        digest = sha256_hex(payload)
        encoded_metadata = self._encode_metadata(
            self._metadata_with_digest(metadata, digest)
        )

        kwargs: dict[str, Any] = {
            "Bucket": self.bucket,
            "Key": self._full_key(normalized),
            "Body": payload,
            "ContentType": content_type,
            "Metadata": encoded_metadata,
        }
        if self._server_side_encryption:
            kwargs["ServerSideEncryption"] = self._server_side_encryption
        response = self.client.put_object(**kwargs)

        return StoredObject(
            key=normalized,
            size_bytes=len(payload),
            content_type=content_type,
            sha256=digest,
            etag=response.get("ETag"),
            metadata=encoded_metadata,
        )

    def get(self, key: str) -> bytes:
        normalized = normalize_key(key)
        try:
            response = self.client.get_object(
                Bucket=self.bucket, Key=self._full_key(normalized)
            )
        except Exception as exc:
            if is_not_found_error(exc):
                raise ObjectNotFoundError(f"object not found: {normalized}") from exc
            raise
        body = response["Body"]
        data = body.read() if hasattr(body, "read") else body
        if isinstance(data, str):
            data = data.encode("utf-8")
        return bytes(data)

    def head(self, key: str) -> StoredObject:
        normalized = normalize_key(key)
        try:
            response = self.client.head_object(
                Bucket=self.bucket, Key=self._full_key(normalized)
            )
        except Exception as exc:
            if is_not_found_error(exc):
                raise ObjectNotFoundError(f"object not found: {normalized}") from exc
            raise
        metadata = dict(response.get("Metadata") or {})
        return StoredObject(
            key=normalized,
            size_bytes=int(response.get("ContentLength", 0)),
            content_type=str(response.get("ContentType") or "application/octet-stream"),
            sha256=metadata.get("sha256"),
            etag=response.get("ETag"),
            metadata=metadata,
        )

    def delete(self, key: str) -> None:
        self.client.delete_object(
            Bucket=self.bucket, Key=self._full_key(key)
        )

    def list_keys(self, prefix: str = "") -> list[str]:
        full_prefix = self._full_prefix(prefix)
        keys: list[str] = []
        token: str | None = None
        while True:
            kwargs: dict[str, Any] = {
                "Bucket": self.bucket,
                "Prefix": full_prefix,
            }
            if token:
                kwargs["ContinuationToken"] = token
            response = self.client.list_objects_v2(**kwargs)
            for item in response.get("Contents") or []:
                keys.append(self._strip_prefix(item["Key"]))
            if not response.get("IsTruncated"):
                break
            token = response.get("NextContinuationToken")
            if not token:
                break
        return sorted(keys)

    def presigned_url(
        self,
        key: str,
        *,
        expires_in: int = 900,
        method: str = "get_object",
    ) -> str:
        if method not in _ALLOWED_PRESIGN_METHODS:
            raise ValueError(
                f"presign method must be one of {sorted(_ALLOWED_PRESIGN_METHODS)}"
            )
        if isinstance(expires_in, bool) or not isinstance(expires_in, int):
            raise ValueError("expires_in must be an integer number of seconds")
        if not 1 <= expires_in <= _MAX_PRESIGN_SECONDS:
            raise ValueError(
                f"expires_in must be between 1 and {_MAX_PRESIGN_SECONDS} seconds"
            )
        params: dict[str, Any] = {
            "Bucket": self.bucket,
            "Key": self._full_key(key),
        }
        if method == "put_object" and self._server_side_encryption:
            params["ServerSideEncryption"] = self._server_side_encryption
        return self.client.generate_presigned_url(
            ClientMethod=method,
            Params=params,
            ExpiresIn=expires_in,
        )


# Friendly alias matching the module name.
S3Storage = S3ObjectStorage

__all__ = ["S3ObjectStorage", "S3Storage"]
