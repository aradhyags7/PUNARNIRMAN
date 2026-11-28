"""Command-line entry point for Dharavi geospatial preprocessing.

The first milestone exposes Sentinel-2 scene discovery. Raster acquisition,
AOI-specific cloud assessment, footprint processing, and block generation
will be added as separately tested stages.
"""
from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

from backend.app.geospatial.imagery import search_sentinel2_scenes


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bbox", nargs=4, type=float, required=True,
                        metavar=("WEST", "SOUTH", "EAST", "NORTH"),
                        help="EPSG:4326 bounding box")
    parser.add_argument("--start", required=True, help="UTC ISO date/time, e.g. 2026-01-01T00:00:00+00:00")
    parser.add_argument("--end", required=True, help="UTC ISO date/time")
    parser.add_argument("--limit", type=int, default=50)
    parser.add_argument("--max-cloud-cover", type=float, default=None,
                        help="Optional scene-level cloud-cover filter (not AOI cloud assessment)")
    parser.add_argument("--output", type=Path, default=Path("data/raw/sentinel2_scene_catalog.json"))
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    start = datetime.fromisoformat(args.start)
    end = datetime.fromisoformat(args.end)
    scenes = search_sentinel2_scenes(
        tuple(args.bbox), start, end, limit=args.limit,
        max_cloud_cover=args.max_cloud_cover,
    )
    args.output.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "source": "Element 84 Earth Search STAC API",
        "endpoint": "https://earth-search.aws.element84.com/v1",
        "collection": "sentinel-2-l2a",
        "queried_at": datetime.now(timezone.utc).isoformat(),
        "bbox_epsg4326": args.bbox,
        "start": start.isoformat(),
        "end": end.isoformat(),
        "scene_level_cloud_filter_percent": args.max_cloud_cover,
        "warning": "Scene cloud cover is not an AOI-specific cloud assessment.",
        "scene_count": len(scenes),
        "scenes": scenes,
    }
    args.output.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    print(f"Saved {len(scenes)} scene metadata records to {args.output}")


if __name__ == "__main__":
    main()
