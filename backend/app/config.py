"""Runtime configuration shared by the API and optimization worker."""

from __future__ import annotations

import math
import os
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]


@dataclass(frozen=True)
class Settings:
    state_dir: Path = REPO_ROOT / ".punarnirman"
    database_path: Path | None = None
    scenarios_dir: Path = REPO_ROOT / "data" / "synthetic"
    assets_dir: Path | None = None
    benchmarks_path: Path = REPO_ROOT / "benchmarks" / "results" / "results.json"
    queue_mode: str = "local"
    sqs_queue_url: str | None = None
    sqs_endpoint_url: str | None = None
    object_storage: str = "local"
    s3_bucket: str | None = None
    s3_prefix: str = "backend"
    s3_endpoint_url: str | None = None
    aws_region: str | None = None
    allowed_origins: tuple[str, ...] = ("http://localhost:5173", "http://127.0.0.1:5173")
    solve_seconds: float = 10.0
    lease_seconds: int = 120
    max_active_jobs: int = 12
    max_attempts: int = 3
    max_request_bytes: int = 16_384

    def __post_init__(self) -> None:
        if self.queue_mode not in ("local", "sqs"):
            raise ValueError("PUNARNIRMAN_QUEUE_MODE must be local or sqs")
        if self.queue_mode == "sqs" and not (self.sqs_queue_url and self.sqs_queue_url.strip()):
            raise ValueError("PUNARNIRMAN_SQS_QUEUE_URL is required for SQS")
        if self.object_storage not in ("local", "s3"):
            raise ValueError("PUNARNIRMAN_OBJECT_STORAGE must be local or s3")
        if self.object_storage == "s3" and not (self.s3_bucket and self.s3_bucket.strip()):
            raise ValueError("PUNARNIRMAN_S3_BUCKET is required for S3 object storage")
        if not math.isfinite(self.solve_seconds) or not 0 < self.solve_seconds <= 15:
            raise ValueError("PUNARNIRMAN_SOLVE_SECONDS must be in (0, 15]")
        if not 60 <= self.lease_seconds < 43_170:
            raise ValueError("PUNARNIRMAN_LEASE_SECONDS must be between 60 and 43169")
        if self.max_active_jobs < 1 or self.max_attempts < 1 or self.max_request_bytes < 1:
            raise ValueError("Job and request limits must be positive")

    @classmethod
    def from_env(cls) -> Settings:
        defaults = cls()
        values = os.environ
        database = values.get("PUNARNIRMAN_DB_PATH")
        assets = values.get("PUNARNIRMAN_ASSETS_DIR")
        origins = values.get("PUNARNIRMAN_ALLOWED_ORIGINS", ",".join(defaults.allowed_origins))
        s3_bucket = (
            values.get("PUNARNIRMAN_S3_BUCKET")
            or values.get("S3_BUCKET")
            or values.get("S3_BUCKET_NAME")
            or values.get("AWS_S3_BUCKET")
            or None
        )
        s3_prefix_raw = (
            values.get("PUNARNIRMAN_S3_PREFIX")
            if "PUNARNIRMAN_S3_PREFIX" in values
            else (
                values.get("S3_KEY_PREFIX")
                if "S3_KEY_PREFIX" in values
                else values.get("S3_PREFIX")
            )
        )
        s3_prefix = defaults.s3_prefix if s3_prefix_raw is None else s3_prefix_raw
        return cls(
            state_dir=Path(values.get("PUNARNIRMAN_STATE_DIR", str(defaults.state_dir))),
            database_path=Path(database) if database else None,
            scenarios_dir=Path(values.get("PUNARNIRMAN_SCENARIOS_DIR", str(defaults.scenarios_dir))),
            assets_dir=Path(assets) if assets else None,
            benchmarks_path=Path(values.get("PUNARNIRMAN_BENCHMARKS_PATH", str(defaults.benchmarks_path))),
            queue_mode=values.get("PUNARNIRMAN_QUEUE_MODE", defaults.queue_mode),
            sqs_queue_url=values.get("PUNARNIRMAN_SQS_QUEUE_URL") or None,
            sqs_endpoint_url=values.get("PUNARNIRMAN_SQS_ENDPOINT_URL") or values.get("SQS_ENDPOINT_URL") or None,
            object_storage=values.get("PUNARNIRMAN_OBJECT_STORAGE", defaults.object_storage),
            s3_bucket=s3_bucket,
            s3_prefix=s3_prefix,
            s3_endpoint_url=values.get("PUNARNIRMAN_S3_ENDPOINT_URL") or values.get("S3_ENDPOINT_URL") or None,
            aws_region=values.get("AWS_REGION") or values.get("AWS_DEFAULT_REGION") or None,
            allowed_origins=tuple(origin.strip() for origin in origins.split(",") if origin.strip()),
            solve_seconds=float(values.get("PUNARNIRMAN_SOLVE_SECONDS", defaults.solve_seconds)),
            lease_seconds=int(values.get("PUNARNIRMAN_LEASE_SECONDS", defaults.lease_seconds)),
            max_active_jobs=int(values.get("PUNARNIRMAN_MAX_ACTIVE_JOBS", defaults.max_active_jobs)),
            max_attempts=int(values.get("PUNARNIRMAN_MAX_ATTEMPTS", defaults.max_attempts)),
            max_request_bytes=int(values.get("PUNARNIRMAN_MAX_REQUEST_BYTES", defaults.max_request_bytes)),
        )
