from datetime import datetime, timezone

import pytest

from backend.app.geospatial.imagery import search_sentinel2_scenes


def test_rejects_invalid_bbox_before_network_call():
    with pytest.raises(ValueError, match="bbox"):
        search_sentinel2_scenes(
            (73.0, 19.0, 72.0, 20.0),
            datetime(2026, 1, 1, tzinfo=timezone.utc),
            datetime(2026, 2, 1, tzinfo=timezone.utc),
        )


def test_requires_timezone_aware_datetimes():
    with pytest.raises(ValueError, match="timezone-aware"):
        search_sentinel2_scenes(
            (72.8, 18.9, 72.9, 19.0),
            datetime(2026, 1, 1),
            datetime(2026, 2, 1),
        )


def test_rejects_invalid_time_range():
    with pytest.raises(ValueError, match="earlier"):
        search_sentinel2_scenes(
            (72.8, 18.9, 72.9, 19.0),
            datetime(2026, 2, 1, tzinfo=timezone.utc),
            datetime(2026, 1, 1, tzinfo=timezone.utc),
        )
