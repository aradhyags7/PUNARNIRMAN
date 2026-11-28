"""Command-line entry point for reproducible Dharavi GIS preprocessing.

Examples
--------
Prepare a real source boundary:
    python scripts/prepare_dharavi.py prepare-boundary \
        --input data/raw/sector2_boundary.gpkg \
        --output-dir data/processed/dharavi

Search the Sentinel-2 L2A catalog by an explicit AOI bbox:
    python scripts/prepare_dharavi.py search-imagery \
        --bbox WEST SOUTH EAST NORTH \
        --start 2026-01-01T00:00:00+00:00 \
        --end 2026-12-31T23:59:59+00:00

The command does not invent boundary coordinates. The user must provide a
source-documented polygon file for the pilot area.
"""
from __future__ import annotations

import argparse
import json
from dataclasses import asdict
from datetime import datetime, timezone
from pathlib import Path

from backend.app.geospatial.geometry import prepare_study_area
from backend.app.geospatial.imagery import search_sentinel2_scenes


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    boundary = commands.add_parser(
        "prepare-boundary",
        help="Validate, dissolve, reproject, and manifest a supplied boundary file.",
    )
    boundary.add_argument("--input", type=Path, required=True, help="Source polygon file (GeoJSON, GPKG, SHP, etc.)")
    boundary.add_argument("--output-dir", type=Path, default=Path("data/processed/dharavi"))

    imagery = commands.add_parser(
        "search-imagery",
        help="Search Earth Search for Sentinel-2 L2A scenes covering an explicit bbox.",
    )
    imagery.add_argument(
        "--bbox", nargs=4, type=float, required=True,
        metavar=("WEST", "SOUTH", "EAST", "NORTH"),
        help="EPSG:4326 bounding box in longitude/latitude order",
    )
    imagery.add_argument("--start", required=True, help="Timezone-aware ISO datetime")
    imagery.add_argument("--end", required=True, help="Timezone-aware ISO datetime")
    imagery.add_argument("--limit", type=int, default=50)
    imagery.add_argument(
        "--max-cloud-cover", type=float, default=None,
        help="Optional scene-level cloud-cover filter; not AOI cloud assessment",
    )
    imagery.add_argument("--output", type=Path, default=Path("data/raw/sentinel2_scene_catalog.json"))
    return parser.parse_args()


def main() -> None:
    args = parse_args()

    if args.command == "prepare-boundary":
        manifest = prepare_study_area(args.input, args.output_dir)
        print(json.dumps(asdict(manifest), indent=2))
        return

    start = datetime.fromisoformat(args.start)
    end = datetime.fromisoformat(args.end)
    scenes = search_sentinel2_scenes(
        tuple(args.bbox),
        start,
        end,
        limit=args.limit,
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
