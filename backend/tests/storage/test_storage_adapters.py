"""Local and S3 object-storage adapters (S3 tested with a fake client)."""

from __future__ import annotations

import io

import pytest

from app.storage import (
    LocalObjectStorage,
    ObjectNotFoundError,
    PresignNotSupportedError,
    S3ObjectStorage,
    StorageConfigurationError,
    UnsafeKeyError,
    dataset_object_key,
    financial_report_object_key,
    normalize_key,
    plan_object_key,
    safe_key_segment,
    scenario_asset_key,
    scenario_object_key,
    schedule_object_key,
    verification_object_key,
)


# ---------------------------------------------------------------------------
# Local adapter
# ---------------------------------------------------------------------------


def test_local_put_get_and_head(tmp_path):
    storage = LocalObjectStorage(tmp_path / "objects")
    stored = storage.put(
        "datasets/D1/blocks.geojson",
        b'{"type":"FeatureCollection"}',
        content_type="application/geo+json",
        metadata={"dataset": "D1"},
    )

    assert stored.key == "datasets/D1/blocks.geojson"
    assert stored.size_bytes == len(b'{"type":"FeatureCollection"}')
    assert stored.content_type == "application/geo+json"
    assert stored.sha256 is not None
    assert stored.metadata["dataset"] == "D1"
    assert stored.metadata["sha256"] == stored.sha256

    assert storage.get(stored.key) == b'{"type":"FeatureCollection"}'
    head = storage.head(stored.key)
    assert head.size_bytes == stored.size_bytes
    assert head.content_type == "application/geo+json"
    assert head.sha256 == stored.sha256
    assert head.metadata["dataset"] == "D1"
    assert storage.exists(stored.key)


def test_local_put_json_and_get_json(tmp_path):
    storage = LocalObjectStorage(tmp_path / "objects")
    stored = storage.put_json("scenarios/S1/scenario.json", {"b": 1, "a": 2})
    assert stored.content_type == "application/json"
    assert storage.get(stored.key) == b'{"a":2,"b":1}'
    assert storage.get_json(stored.key) == {"a": 2, "b": 1}


def test_local_overwrite_and_delete(tmp_path):
    storage = LocalObjectStorage(tmp_path / "objects")
    first = storage.put("a/b.json", b"one")
    second = storage.put("a/b.json", b"two")
    assert first.sha256 != second.sha256
    assert storage.get("a/b.json") == b"two"

    storage.delete("a/b.json")
    assert not storage.exists("a/b.json")
    storage.delete("a/b.json")  # idempotent


def test_local_list_keys_excludes_metadata_and_sorts(tmp_path):
    storage = LocalObjectStorage(tmp_path / "objects")
    storage.put("results/J1/P1/plan.json", b"p")
    storage.put("results/J1/P1/schedule.json", b"s")
    storage.put("scenarios/S1/scenario.json", b"x")

    assert storage.list_keys() == [
        "results/J1/P1/plan.json",
        "results/J1/P1/schedule.json",
        "scenarios/S1/scenario.json",
    ]
    assert storage.list_keys("results/") == [
        "results/J1/P1/plan.json",
        "results/J1/P1/schedule.json",
    ]
    assert storage.list_keys("missing/") == []


@pytest.mark.parametrize(
    "key",
    [
        "../escape.json",
        "/absolute.json",
        "a//b.json",
        "a/../b.json",
        "a\\b.json",
        "a:b.json",
        ".hidden.json",
    ],
)
def test_local_rejects_unsafe_keys(tmp_path, key):
    storage = LocalObjectStorage(tmp_path / "objects")
    with pytest.raises(UnsafeKeyError):
        storage.put(key, b"x")


def test_local_missing_object(tmp_path):
    storage = LocalObjectStorage(tmp_path / "objects")
    assert not storage.exists("missing.json")
    with pytest.raises(ObjectNotFoundError):
        storage.get("missing.json")
    with pytest.raises(ObjectNotFoundError):
        storage.head("missing.json")
    storage.delete("missing.json")


def test_local_presign_is_unsupported(tmp_path):
    storage = LocalObjectStorage(tmp_path / "objects")
    with pytest.raises(PresignNotSupportedError):
        storage.presigned_url("a.json")


def test_local_put_requires_bytes(tmp_path):
    storage = LocalObjectStorage(tmp_path / "objects")
    with pytest.raises(TypeError):
        storage.put("a.json", "not bytes")  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Key helpers
# ---------------------------------------------------------------------------


def test_stable_key_helpers():
    assert scenario_object_key("S1") == "scenarios/S1/scenario.json"
    assert (
        scenario_asset_key("S1", "upload.geojson")
        == "scenarios/S1/assets/upload.geojson"
    )
    assert dataset_object_key("D1", "blocks.geojson") == "datasets/D1/blocks.geojson"
    assert schedule_object_key("J1", "P1") == "results/J1/P1/schedule.json"
    assert plan_object_key("J1", "P1") == "results/J1/P1/plan.json"
    assert (
        verification_object_key("J1", "P1")
        == "results/J1/P1/verification.json"
    )
    assert (
        financial_report_object_key("J1", "P1")
        == "results/J1/P1/financial_report.json"
    )


def test_key_validation_helpers():
    assert normalize_key("a/b/c.json") == "a/b/c.json"
    assert safe_key_segment("PLAN_1") == "PLAN_1"
    for bad in ["../x", "a/../b", "/a", "a/", "a//b", "a\\b", "a:b", ".x"]:
        with pytest.raises(UnsafeKeyError):
            normalize_key(bad)
    with pytest.raises(UnsafeKeyError):
        scenario_object_key("../evil")


# ---------------------------------------------------------------------------
# S3 adapter with a fake client
# ---------------------------------------------------------------------------


class FakeNoSuchKey(Exception):
    response = {"Error": {"Code": "NoSuchKey"}}


class FakeS3Client:
    """Minimal boto3 S3 surface used by the adapter."""

    def __init__(self, *, page_size: int = 2) -> None:
        self.objects: dict[str, dict] = {}
        self.put_calls: list[dict] = []
        self.presign_calls: list[tuple] = []
        self.page_size = page_size

    def put_object(self, **kwargs):
        self.put_calls.append(kwargs)
        body = kwargs["Body"]
        if hasattr(body, "read"):
            body = body.read()
        self.objects[kwargs["Key"]] = {
            "Body": bytes(body),
            "ContentType": kwargs.get("ContentType"),
            "Metadata": dict(kwargs.get("Metadata") or {}),
            "ServerSideEncryption": kwargs.get("ServerSideEncryption"),
        }
        return {"ETag": '"fake-etag"'}

    def get_object(self, Bucket, Key):
        if Key not in self.objects:
            raise FakeNoSuchKey(Key)
        obj = self.objects[Key]
        return {
            "Body": io.BytesIO(obj["Body"]),
            "ContentLength": len(obj["Body"]),
            "ContentType": obj["ContentType"],
            "Metadata": dict(obj["Metadata"]),
            "ETag": '"fake-etag"',
        }

    def head_object(self, Bucket, Key):
        if Key not in self.objects:
            raise FakeNoSuchKey(Key)
        obj = self.objects[Key]
        return {
            "ContentLength": len(obj["Body"]),
            "ContentType": obj["ContentType"],
            "Metadata": dict(obj["Metadata"]),
            "ETag": '"fake-etag"',
        }

    def delete_object(self, Bucket, Key):
        self.objects.pop(Key, None)
        return {}

    def list_objects_v2(self, Bucket, Prefix="", ContinuationToken=None):
        keys = sorted(key for key in self.objects if key.startswith(Prefix))
        start = int(ContinuationToken) if ContinuationToken else 0
        page = keys[start : start + self.page_size]
        truncated = start + self.page_size < len(keys)
        response = {
            "Contents": [
                {"Key": key, "Size": len(self.objects[key]["Body"])}
                for key in page
            ],
            "IsTruncated": truncated,
        }
        if truncated:
            response["NextContinuationToken"] = str(start + self.page_size)
        return response

    def generate_presigned_url(self, ClientMethod, Params, ExpiresIn):
        self.presign_calls.append((ClientMethod, dict(Params), ExpiresIn))
        return (
            f"https://example.invalid/{Params['Bucket']}/{Params['Key']}"
            f"?expires={ExpiresIn}"
        )


def _s3(client: FakeS3Client, **kwargs) -> S3ObjectStorage:
    return S3ObjectStorage(
        "private-bucket", client=client, prefix="punarnirman", **kwargs
    )


def test_s3_put_is_private_and_encrypted():
    client = FakeS3Client()
    storage = _s3(client)
    stored = storage.put(
        "results/J1/P1/plan.json",
        b'{"plan":1}',
        content_type="application/json",
        metadata={"document": "plan"},
    )

    assert stored.key == "results/J1/P1/plan.json"
    assert stored.sha256 is not None
    call = client.put_calls[0]
    assert call["Bucket"] == "private-bucket"
    assert call["Key"] == "punarnirman/results/J1/P1/plan.json"
    assert "ACL" not in call
    assert call["ServerSideEncryption"] == "AES256"
    assert call["Metadata"]["document"] == "plan"
    assert call["Metadata"]["sha256"] == stored.sha256


def test_s3_get_head_exists_and_missing():
    client = FakeS3Client()
    storage = _s3(client)
    storage.put("a/b.json", b"payload", content_type="application/json")

    assert storage.get("a/b.json") == b"payload"
    head = storage.head("a/b.json")
    assert head.size_bytes == 7
    assert head.content_type == "application/json"
    assert head.sha256 is not None
    assert storage.exists("a/b.json")

    assert not storage.exists("missing.json")
    with pytest.raises(ObjectNotFoundError):
        storage.get("missing.json")
    with pytest.raises(ObjectNotFoundError):
        storage.head("missing.json")


def test_s3_delete_is_idempotent():
    client = FakeS3Client()
    storage = _s3(client)
    storage.put("a.json", b"x")
    storage.delete("a.json")
    storage.delete("a.json")
    assert not storage.exists("a.json")


def test_s3_list_keys_paginates_and_strips_prefix():
    client = FakeS3Client(page_size=2)
    storage = _s3(client)
    storage.put("results/J1/P1/plan.json", b"1")
    storage.put("results/J1/P1/schedule.json", b"2")
    storage.put("results/J1/P1/verification.json", b"3")
    storage.put("scenarios/S1/scenario.json", b"4")

    assert storage.list_keys("results/") == [
        "results/J1/P1/plan.json",
        "results/J1/P1/schedule.json",
        "results/J1/P1/verification.json",
    ]
    assert len(storage.list_keys()) == 4


def test_s3_presigned_urls_are_short_lived():
    client = FakeS3Client()
    storage = _s3(client)

    url = storage.presigned_url("results/J1/P1/plan.json")
    assert "expires=900" in url
    method, params, expires = client.presign_calls[-1]
    assert method == "get_object"
    assert params["Bucket"] == "private-bucket"
    assert params["Key"] == "punarnirman/results/J1/P1/plan.json"
    assert expires == 900

    storage.presigned_url("results/J1/P1/plan.json", expires_in=60)
    assert client.presign_calls[-1][2] == 60

    with pytest.raises(ValueError):
        storage.presigned_url("a.json", expires_in=0)
    with pytest.raises(ValueError):
        storage.presigned_url("a.json", expires_in=3601)
    with pytest.raises(ValueError):
        storage.presigned_url("a.json", expires_in=True)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        storage.presigned_url("a.json", method="delete_object")


def test_s3_put_presign_includes_encryption():
    client = FakeS3Client()
    storage = _s3(client)
    storage.presigned_url("a.json", method="put_object")
    _, params, _ = client.presign_calls[-1]
    assert params["ServerSideEncryption"] == "AES256"


def test_s3_from_env():
    client = FakeS3Client()
    storage = S3ObjectStorage.from_env(
        {
            "PUNARNIRMAN_S3_BUCKET": "bucket-from-env",
            "PUNARNIRMAN_S3_PREFIX": "prefix",
            "AWS_REGION": "ap-south-1",
            "PUNARNIRMAN_S3_ENDPOINT_URL": "http://localhost:4566",
        },
        client=client,
    )
    assert storage.bucket == "bucket-from-env"
    assert storage.prefix == "prefix"

    with pytest.raises(StorageConfigurationError):
        S3ObjectStorage.from_env({}, client=client)

    with pytest.raises(StorageConfigurationError):
        S3ObjectStorage.from_env({"PUNARNIRMAN_S3_BUCKET": "   "}, client=client)

    default_prefix = S3ObjectStorage.from_env(
        {"PUNARNIRMAN_S3_BUCKET": "bucket-default"},
        client=client,
    )
    assert default_prefix.prefix == "backend"

    empty_prefix = S3ObjectStorage.from_env(
        {"PUNARNIRMAN_S3_BUCKET": "bucket-root", "PUNARNIRMAN_S3_PREFIX": ""},
        client=client,
    )
    assert empty_prefix.prefix == ""

    with pytest.raises(UnsafeKeyError):
        S3ObjectStorage.from_env(
            {"PUNARNIRMAN_S3_BUCKET": "bucket-bad", "PUNARNIRMAN_S3_PREFIX": "../bad"},
            client=client,
        )


def test_s3_metadata_must_be_ascii():
    client = FakeS3Client()
    storage = _s3(client)
    with pytest.raises(StorageConfigurationError):
        storage.put("a.json", b"x", metadata={"document": "caf\u00e9"})
