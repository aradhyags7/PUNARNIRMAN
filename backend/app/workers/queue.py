"""Transport for the durable SQLite outbox when running on Amazon SQS."""

from __future__ import annotations

import json
import logging
import os
from dataclasses import dataclass
from typing import Any, Mapping

LOG = logging.getLogger(__name__)


@dataclass(frozen=True)
class Delivery:
    job_id: str
    receipt: str


class SqsQueue:
    def __init__(
        self,
        url: str,
        lease_seconds: int,
        *,
        client: Any | None = None,
        region_name: str | None = None,
        endpoint_url: str | None = None,
    ) -> None:
        if not url or not str(url).strip():
            raise ValueError("SQS queue URL is required")
        self.url = str(url).strip()
        self.visibility_seconds = lease_seconds + 30
        self._client = client
        self._region_name = region_name
        self._endpoint_url = endpoint_url

    @classmethod
    def from_env(
        cls,
        lease_seconds: int,
        env: Mapping[str, str] | None = None,
        *,
        client: Any | None = None,
    ) -> SqsQueue:
        values = os.environ if env is None else env
        url = values.get("PUNARNIRMAN_SQS_QUEUE_URL") or values.get("SQS_QUEUE_URL")
        if not url or not url.strip():
            raise ValueError("PUNARNIRMAN_SQS_QUEUE_URL is required for SQS")
        return cls(
            url,
            lease_seconds,
            client=client,
            region_name=values.get("AWS_REGION") or values.get("AWS_DEFAULT_REGION") or None,
            endpoint_url=values.get("PUNARNIRMAN_SQS_ENDPOINT_URL") or values.get("SQS_ENDPOINT_URL") or None,
        )

    @property
    def client(self) -> Any:
        if self._client is None:
            try:
                import boto3  # type: ignore[import-not-found]
                from botocore.config import Config  # type: ignore[import-not-found]
            except ImportError as exc:  # pragma: no cover - depends on env
                raise RuntimeError("boto3 is required for SqsQueue; install it or inject a client") from exc
            self._client = boto3.client(
                "sqs",
                region_name=self._region_name,
                endpoint_url=self._endpoint_url,
                config=Config(connect_timeout=3, read_timeout=20, retries={"total_max_attempts": 2}),
            )
        return self._client

    def publish(self, job_id: str) -> None:
        self.client.send_message(
            QueueUrl=self.url, MessageBody=json.dumps({"schema_version": "1.0", "job_id": job_id}),
        )

    def receive(self) -> Delivery | None:
        payload = self.client.receive_message(
            QueueUrl=self.url, MaxNumberOfMessages=1, WaitTimeSeconds=10,
            VisibilityTimeout=self.visibility_seconds,
        )
        for message in payload.get("Messages", []):
            try:
                body = json.loads(message["Body"])
            except (KeyError, TypeError, ValueError):
                LOG.warning("Skipping malformed SQS message payload")
                continue
            if (
                isinstance(body, dict) and body.get("schema_version") == "1.0"
                and isinstance(body.get("job_id"), str) and body["job_id"]
                and isinstance(message.get("ReceiptHandle"), str)
            ):
                return Delivery(body["job_id"], message["ReceiptHandle"])
            LOG.warning("Skipping unrecognized SQS message schema")
        # The configured SQS redrive policy handles malformed messages.
        return None

    def acknowledge(self, delivery: Delivery) -> None:
        self.client.delete_message(QueueUrl=self.url, ReceiptHandle=delivery.receipt)
