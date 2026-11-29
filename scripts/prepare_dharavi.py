"""Command-line entry point for reproducible Dharavi GIS preprocessing.

Examples
--------
Prepare a real source boundary:
    python scripts/prepare_dharavi.py prepare-boundary \
        --input data/raw/sector2_boundary.gpkg \
        --output-dir data/processed/dharavi

Search the Sentinel-2 L2A catalog:
    python scripts/prepare_dharavi.py search-imagery \
        --bbox WEST SOUTH EAST NORTH \
        --start 2026-01-01T00:00:00+00:00 \
        --end 2026-12-31T23:59:59+00:00

Download a selected scene by its recorded scene ID:
    python scripts/prepare_dharavi.py download-rgb \
        --scene-catalog data/raw/sentinel2_scene_catalog.json \
        --scene-id SCENE_ID \
        --boundary data/processed/dharavi/boundary.geojson \
        --output data/processed/dharavi/satellite_rgb.png

The commands do not invent boundary coordinates. A source-documented
polygon must be supplied for the pilot area.
"""
from __future__ import annotations

import argparse
import json
import sys
from dataclasses import asdict
from datetime import datetime, timezone
from pathlib import Path

# Allow direct execution via `python scripts/prepare_dharavi.py` from any cwd.
REPOSITORY_ROOT = Path(__file__).resolve().parents[1]
if str(REPOSITORY_ROOT) not in sys.path:
    sys.path.insert(0, str(REPOSITORY_ROOT))

from backend.app.geospatial.blocks import generate_redevelopment_blocks
from backend.app.geospatial.footprints import download_google_open_buildings
from backend.app.geospatial.geometry import prepare_study_area
from backend.app.geospatial.imagery import search_sentinel2_scenes
from backend.app.geospatial.raster import download_sentinel2_rgb
from backend.app.geospatial.roads import download_osm_roads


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

    download = commands.add_parser(
        "download-rgb",
        help="Clip and render a selected scene catalog entry as an RGB GeoTIFF-derived PNG.",
    )
    download.add_argument("--scene-catalog", type=Path, required=True)
    download.add_argument("--scene-id", required=True)
    download.add_argument("--boundary", type=Path, required=True)
    download.add_argument("--output", type=Path, default=Path("data/processed/dharavi/satellite_rgb.png"))
    download.add_argument("--max-dimension", type=int, default=4096)
    download.add_argument("--context-buffer-m", type=int, default=0)

    buildings = commands.add_parser(
        "download-buildings",
        help="Download and clip Google Open Buildings V3 shards for the supplied boundary.",
    )
    buildings.add_argument("--boundary", type=Path, required=True)
    buildings.add_argument("--output", type=Path, default=Path("data/processed/dharavi/buildings.geojson"))
    buildings.add_argument("--cache-dir", type=Path, default=Path("data/raw/open_buildings_v3"))
    buildings.add_argument("--precision-target", choices=("80", "85", "90", "published_min"), default="90")
    buildings.add_argument("--max-total-download-mb", type=int, default=1000)

    blocks = commands.add_parser(
        "generate-blocks",
        help="Partition the study boundary into 10-25 computational redevelopment blocks.",
    )
    blocks.add_argument("--boundary", type=Path, required=True)
    blocks.add_argument("--buildings", type=Path, required=True)
    blocks.add_argument("--output", type=Path, default=Path("data/processed/dharavi/blocks.geojson"))
    blocks.add_argument("--target-blocks", type=int, default=15)
    blocks.add_argument("--min-blocks", type=int, default=10)
    blocks.add_argument("--max-blocks", type=int, default=25)
    blocks.add_argument("--metric-crs", default="EPSG:32643")
    blocks.add_argument(
        "--partition-method",
        choices=("boundary_clipped_grid", "component_equal_area"),
        default="boundary_clipped_grid",
    )

    roads = commands.add_parser(
        "download-roads",
        help="Download OpenStreetMap highway ways and clip them to the study boundary.",
    )
    roads.add_argument("--boundary", type=Path, required=True)
    roads.add_argument("--output", type=Path, default=Path("data/processed/dharavi/roads.geojson"))
    roads.add_argument("--endpoint", default="https://overpass-api.de/api/interpreter")
    roads.add_argument("--timeout-seconds", type=int, default=60)

    return parser.parse_args()


def main() -> None:
    args = parse_args()

    if args.command == "prepare-boundary":
        manifest = prepare_study_area(args.input, args.output_dir)
        print(json.dumps(asdict(manifest), indent=2))
        return

    if args.command == "search-imagery":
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
        return

    if args.command == "download-roads":
        manifest = download_osm_roads(
            args.boundary,
            args.output,
            endpoint=args.endpoint,
            timeout_seconds=args.timeout_seconds,
        )
        print(json.dumps(manifest, indent=2))
        return

    if args.command == "generate-blocks":
        manifest = generate_redevelopment_blocks(
            args.boundary,
            args.buildings,
            args.output,
            target_blocks=args.target_blocks,
            min_blocks=args.min_blocks,
            max_blocks=args.max_blocks,
            metric_crs=args.metric_crs,
            partition_method=args.partition_method,
        )
        print(json.dumps(manifest, indent=2))
        return

    if args.command == "download-buildings":
        manifest = download_google_open_buildings(
            args.boundary,
            args.output,
            cache_dir=args.cache_dir,
            precision_target=args.precision_target,
            max_total_download_mb=args.max_total_download_mb,
        )
        print(json.dumps(manifest, indent=2))
        return

    catalog = json.loads(args.scene_catalog.read_text(encoding="utf-8"))
    scenes = catalog.get("scenes", [])
    selected = next((scene for scene in scenes if scene.get("scene_id") == args.scene_id), None)
    if selected is None:
        available = [scene.get("scene_id") for scene in scenes]
        raise ValueError(f"Scene {args.scene_id!r} not found. Available scene IDs: {available}")
    metadata = download_sentinel2_rgb(
        selected,
        args.boundary,
        args.output,
        max_dimension=args.max_dimension,
        context_buffer_m=args.context_buffer_m,
    )
    print(json.dumps(metadata, indent=2))


if __name__ == "__main__":
    main()
