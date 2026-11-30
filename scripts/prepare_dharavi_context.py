"""CLI script to fetch and cache surrounding Dharavi OSM context geometry."""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.app.geospatial.context import build_surrounding_context


def main() -> None:
    dharavi = ROOT / "data" / "processed" / "dharavi"
    prov = build_surrounding_context(
        boundary_path=dharavi / "boundary.geojson",
        study_buildings_path=dharavi / "buildings_published_min.geojson",
        output_dir=dharavi,
        buffer_m=300.0,
        cache_path=ROOT / "data" / "raw" / "osm_context_cache.json",
    )
    print(json.dumps(prov, indent=2))


if __name__ == "__main__":
    main()
