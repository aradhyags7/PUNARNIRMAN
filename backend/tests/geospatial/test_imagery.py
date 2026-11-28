from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from backend.app.geospatial import imagery


def valid_dates():
    return (
        datetime(2026, 1, 1, tzinfo=timezone.utc),
        datetime(2026, 2, 1, tzinfo=timezone.utc),
    )


def test_rejects_invalid_bbox_before_network_call():
    start, end = valid_dates()
    with pytest.raises(ValueError, match="bbox"):
        imagery.search_sentinel2_scenes((73.0, 19.0, 72.0, 20.0), start, end)


def test_requires_timezone_aware_datetimes():
    with pytest.raises(ValueError, match="timezone-aware"):
        imagery.search_sentinel2_scenes(
            (72.8, 18.9, 72.9, 19.0),
            datetime(2026, 1, 1),
            datetime(2026, 2, 1),
        )


def test_rejects_invalid_time_range():
    with pytest.raises(ValueError, match="earlier"):
        imagery.search_sentinel2_scenes(
            (72.8, 18.9, 72.9, 19.0),
            datetime(2026, 2, 1, tzinfo=timezone.utc),
            datetime(2026, 1, 1, tzinfo=timezone.utc),
        )


@pytest.mark.parametrize("limit", [0, -1, 1001])
def test_rejects_unbounded_or_invalid_result_limit(limit):
    start, end = valid_dates()
    with pytest.raises(ValueError, match="limit"):
        imagery.search_sentinel2_scenes((72.8, 18.9, 72.9, 19.0), start, end, limit=limit)


def test_rejects_invalid_cloud_cover_threshold():
    start, end = valid_dates()
    with pytest.raises(ValueError, match="max_cloud_cover"):
        imagery.search_sentinel2_scenes(
            (72.8, 18.9, 72.9, 19.0), start, end, max_cloud_cover=101
        )


def test_search_is_bounded_sorted_and_returns_scene_metadata(monkeypatch):
    start, end = valid_dates()
    captured = {}
    scene_datetime = datetime(2026, 1, 15, tzinfo=timezone.utc)
    asset = SimpleNamespace(
        href="https://example.test/b04.tif",
        media_type="image/tiff",
        roles=["data"],
        to_dict=lambda: {
            "href": "https://example.test/b04.tif",
            "type": "image/tiff",
            "roles": ["data"],
            "raster:bands": [{"scale": 0.0001, "offset": -0.1}],
        },
    )
    item = SimpleNamespace(
        id="sentinel-scene-001",
        collection_id="sentinel-2-l2a",
        datetime=scene_datetime,
        properties={"eo:cloud_cover": 12.5},
        bbox=[72.8, 18.9, 72.9, 19.0],
        assets={"red": asset},
    )

    class FakeSearch:
        def items(self):
            return [item]

    class FakeClient:
        def search(self, **kwargs):
            captured.update(kwargs)
            return FakeSearch()

    monkeypatch.setattr(imagery.Client, "open", lambda url: FakeClient())
    scenes = imagery.search_sentinel2_scenes(
        (72.8, 18.9, 72.9, 19.0), start, end, limit=7, max_cloud_cover=20
    )

    assert captured["collections"] == ["sentinel-2-l2a"]
    assert captured["max_items"] == 7
    assert captured["limit"] == 7
    assert captured["query"] == {"eo:cloud_cover": {"lte": 20}}
    assert scenes[0]["scene_id"] == "sentinel-scene-001"
    assert scenes[0]["scene_cloud_cover_percent"] == 12.5
    assert scenes[0]["assets"]["red"]["href"] == "https://example.test/b04.tif"
    assert scenes[0]["assets"]["red"]["raster:bands"][0]["offset"] == -0.1
