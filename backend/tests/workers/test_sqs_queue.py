"""Tests for SqsQueue, AWS Settings validation, and local-mode isolation."""

from __future__ import annotations

import json
import sys

import pytest

from app.config import Settings
from app.workers.queue import Delivery, SqsQueue


class FakeSqsClient:
    """Minimal boto3 SQS surface used by SqsQueue."""

    def __init__(self) -> None:
        self.sent: list[dict] = []
        self.received_calls: list[dict] = []
        self.deleted: list[dict] = []
        self.inbox: list[dict] = []

    def send_message(self, **kwargs):
        self.sent.append(kwargs)
        return {"MessageId": f"msg-{len(self.sent)}"}

    def receive_message(self, **kwargs):
        self.received_calls.append(kwargs)
        if not self.inbox:
            return {}
        return {"Messages": [self.inbox.pop(0)]}

    def delete_message(self, **kwargs):
        self.deleted.append(kwargs)
        return {}


def test_sqs_publish_receive_and_acknowledge():
    client = FakeSqsClient()
    queue = SqsQueue(
        "https://sqs.ap-south-1.amazonaws.com/123456789012/punarnirman-jobs",
        lease_seconds=120,
        client=client,
        region_name="ap-south-1",
    )

    queue.publish("job_abc123")
    assert len(client.sent) == 1
    assert client.sent[0]["QueueUrl"] == queue.url
    assert json.loads(client.sent[0]["MessageBody"]) == {
        "schema_version": "1.0",
        "job_id": "job_abc123",
    }

    assert queue.receive() is None

    client.inbox.append({"Body": client.sent[0]["MessageBody"], "ReceiptHandle": "rcpt-1"})
    delivery = queue.receive()
    assert delivery == Delivery(job_id="job_abc123", receipt="rcpt-1")
    assert client.received_calls[-1]["VisibilityTimeout"] == 150
    assert client.received_calls[-1]["WaitTimeSeconds"] == 10

    queue.acknowledge(delivery)
    assert client.deleted == [{"QueueUrl": queue.url, "ReceiptHandle": "rcpt-1"}]


@pytest.mark.parametrize(
    "bad_message",
    [
        {"Body": "not-json", "ReceiptHandle": "rcpt-bad"},
        {"Body": json.dumps({"schema_version": "2.0", "job_id": "job_1"}), "ReceiptHandle": "rcpt-v2"},
        {"Body": json.dumps({"schema_version": "1.0", "job_id": ""}), "ReceiptHandle": "rcpt-empty"},
        {"Body": json.dumps({"schema_version": "1.0", "job_id": "job_1"})},
    ],
)
def test_sqs_receive_skips_malformed_messages(bad_message):
    client = FakeSqsClient()
    client.inbox.append(bad_message)
    queue = SqsQueue("https://sqs.example.invalid/q", lease_seconds=60, client=client)
    assert queue.receive() is None


def test_sqs_from_env_and_endpoint_config():
    client = FakeSqsClient()
    queue = SqsQueue.from_env(
        90,
        {
            "PUNARNIRMAN_SQS_QUEUE_URL": "http://localhost:4566/000000000000/jobs",
            "AWS_REGION": "ap-south-1",
            "PUNARNIRMAN_SQS_ENDPOINT_URL": "http://localhost:4566",
        },
        client=client,
    )
    assert queue.url == "http://localhost:4566/000000000000/jobs"
    assert queue.visibility_seconds == 120
    assert queue._region_name == "ap-south-1"
    assert queue._endpoint_url == "http://localhost:4566"

    with pytest.raises(ValueError):
        SqsQueue.from_env(90, {}, client=client)


def test_settings_aws_validation_and_local_mode_without_boto3(monkeypatch):
    monkeypatch.delenv("PUNARNIRMAN_QUEUE_MODE", raising=False)
    monkeypatch.delenv("PUNARNIRMAN_OBJECT_STORAGE", raising=False)
    # Simulate environment where boto3 is not available
    monkeypatch.setitem(sys.modules, "boto3", None)
    local = Settings.from_env()
    assert local.queue_mode == "local"
    assert local.object_storage == "local"
    assert local.s3_prefix == "backend"

    with pytest.raises(ValueError, match="PUNARNIRMAN_SQS_QUEUE_URL"):
        Settings(queue_mode="sqs")

    with pytest.raises(ValueError, match="PUNARNIRMAN_S3_BUCKET"):
        Settings(object_storage="s3")

    aws_settings = Settings(
        queue_mode="sqs",
        sqs_queue_url="https://sqs.ap-south-1.amazonaws.com/123456789012/jobs",
        object_storage="s3",
        s3_bucket="punarnirman-results",
        aws_region="ap-south-1",
    )
    assert aws_settings.s3_prefix == "backend"
    assert aws_settings.aws_region == "ap-south-1"
