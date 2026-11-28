"""Discover Sentinel-2 L2A scenes intersecting a supplied study boundary.

This module searches metadata only. It does not download raster assets or
assume a particular scene is suitable; the caller must inspect AOI cloud,
coverage, assets, and acquisition time before selecting a scene.
"""
from __future__ import annotations

from datetime import datetime
from typing import Any

from pystac_client import Client

EARTH_SEARCH_URL = "https://earth-search.aws.element84.com/v1"
SENTINEL2_COLLECTION = "sentinel-2-l2a"


def search_sentinel2_scenes(
    bbox: tuple[float, float, float, float],
    start: datetime,
    end: datetime,
    *,
    limit: int = 50,
    max_cloud_cover: float | None = None,
) -> list[dict[str, Any]]:
    """Return scene metadata for an AOI bbox and UTC time interval.

    bbox order is (west, south, east, north) in EPSG:4326.
    Cloud cover is scene-level metadata only, not an AOI cloud assessment.
    """
    west, south, east, north = bbox
    if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
        raise ValueError("bbox must be a valid EPSG:4326 (west, south, east, north) extent")
    if start.tzinfo is None or end.tzinfo is None:
        raise ValueError("start and end must be timezone-aware datetimes")
    if start >= end:
        raise ValueError("start must be earlier than end")
    if not 1 <= limit <= 1000:
        raise ValueError("limit must be between 1 and 1000")
    if max_cloud_cover is not None and not 0 <= max_cloud_cover <= 100:
        raise ValueError("max_cloud_cover must be between 0 and 100")

    client = Client.open(EARTH_SEARCH_URL)
    search = client.search(
        collections=[SENTINEL2_COLLECTION],
        bbox=[west, south, east, north],
        datetime=f"{start.isoformat()}/{end.isoformat()}",
        limit=min(limit, 100),
        max_items=limit,
        sortby=[{"field": "properties.eo:cloud_cover", "direction": "asc"}],
        query={"eo:cloud_cover": {"lte": max_cloud_cover}} if max_cloud_cover is not None else None,
    )

    scenes: list[dict[str, Any]] = []
    for item in search.items():
        scenes.append({
            "scene_id": item.id,
            "collection_id": item.collection_id,
            "acquisition_datetime": item.datetime.isoformat() if item.datetime else None,
            "scene_cloud_cover_percent": item.properties.get("eo:cloud_cover"),
            "bbox": list(item.bbox) if item.bbox else None,
            "assets": {key: asset.to_dict() for key, asset in item.assets.items()},
        })
    # Sort locally; Earth Search need not implement the optional STAC Sort extension.
    scenes.sort(
        key=lambda scene: (
            scene["scene_cloud_cover_percent"] is None,
            scene["scene_cloud_cover_percent"] if scene["scene_cloud_cover_percent"] is not None else 101,
            -(datetime.fromisoformat(scene["acquisition_datetime"]).timestamp())
            if scene["acquisition_datetime"] else 0,
            scene["scene_id"],
        )
    )
    return scenes
