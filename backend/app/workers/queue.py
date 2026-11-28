"""Transport for the durable SQLite outbox when running on Amazon SQS."""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

import boto3
from botocore.config import Config


@dataclass(frozen=True)
class Delivery:
    job_id: str
    receipt: str


class SqsQueue:
    def __init__(self, url: str, lease_seconds: int, *, client: Any | None = None) -> None:
        self.url = url
        self.visibility_seconds = lease_seconds + 30
        self.client = client if client is not None else boto3.client(
            "sqs", config=Config(connect_timeout=3, read_timeout=20, retries={"total_max_attempts": 2}),
        )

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
                continue
            if (
                isinstance(body, dict) and body.get("schema_version") == "1.0"
                and isinstance(body.get("job_id"), str) and body["job_id"]
                and isinstance(message.get("ReceiptHandle"), str)
            ):
                return Delivery(body["job_id"], message["ReceiptHandle"])
        # The configured SQS redrive policy handles malformed messages.
        return None

    def acknowledge(self, delivery: Delivery) -> None:
        self.client.delete_message(QueueUrl=self.url, ReceiptHandle=delivery.receipt)
