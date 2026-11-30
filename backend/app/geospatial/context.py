"""Fetch and validate real surrounding Dharavi geographic context from OpenStreetMap.

Strictly separates surrounding context geometry (outside Kumbhar Wada) from
the optimization study boundary so context buildings never enter redevelopment
calculations or change during simulation.
"""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import requests
import shapely
from pyproj import Transformer
from shapely.geometry import LineString, Polygon, box, mapping, shape
from shapely.ops import unary_union

METRIC_CRS = "EPSG:32643"
TO_METRES = Transformer.from_crs("EPSG:4326", METRIC_CRS, always_xy=True)
TO_WGS84 = Transformer.from_crs(METRIC_CRS, "EPSG:4326", always_xy=True)
OVERPASS_URLS = (
    "https://overpass-api.de/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
)


def _project(geom, transformer=TO_METRES):
    return shapely.transform(geom, transformer.transform, interleaved=False)


def _parse_height_m(tags: dict[str, Any]) -> tuple[float, str]:
    """Documented Section 10 height hierarchy: measured/tagged -> floor count -> illustrative 4 m."""
    raw_height = tags.get("height")
    if isinstance(raw_height, str):
        match = re.match(r"^\s*([0-9]+(?:\.[0-9]+)?)\s*(?:m|meter|meters)?\s*$", raw_height, re.IGNORECASE)
        if match:
            val = float(match.group(1))
            if 2.0 <= val <= 150.0:
                return round(val, 2), "OSM height tag"

    raw_levels = tags.get("building:levels")
    if isinstance(raw_levels, str):
        try:
            levels = float(raw_levels.strip())
            if 1.0 <= levels <= 50.0:
                return round(levels * 3.0, 2), "OSM building:levels (3 m/floor)"
        except ValueError:
            pass

    return 4.0, "Illustrative 4 m assumption"


def build_surrounding_context(
    boundary_path: Path,
    study_buildings_path: Path,
    output_dir: Path,
    *,
    buffer_m: float = 360.0,
    cache_path: Path | None = None,
) -> dict[str, Any]:
    """Download, clip, validate, and write surrounding Dharavi context layers."""
    boundary_fc = json.loads(boundary_path.read_text(encoding="utf-8"))
    study_geom_wgs = unary_union([shape(f["geometry"]) for f in boundary_fc["features"]])
    study_geom_m = shapely.make_valid(_project(study_geom_wgs, TO_METRES))

    west, south, east, north = study_geom_m.bounds
    context_box_m = box(west - buffer_m, south - buffer_m, east + buffer_m, north + buffer_m)
    context_box_wgs = _project(context_box_m, TO_WGS84)
    bw, bs, be, bn = context_box_wgs.bounds

    if cache_path is not None and cache_path.is_file():
        elements = json.loads(cache_path.read_text(encoding="utf-8")).get("elements", [])
    else:
        queries = [
            f'[out:json][timeout:45];(way["highway"]({bs:.6f},{bw:.6f},{bn:.6f},{be:.6f});way["railway"]({bs:.6f},{bw:.6f},{bn:.6f},{be:.6f}););out geom;',
            f'[out:json][timeout:45];way["building"]({bs:.6f},{bw:.6f},{bn:.6f},{be:.6f});out geom;',
        ]
        elements = []
        for q in queries:
            payload = None
            last_exc: Exception | None = None
            for endpoint in OVERPASS_URLS:
                try:
                    response = requests.post(
                        endpoint,
                        data={"data": q},
                        headers={"User-Agent": "PUNARNIRMAN-GeoContext/1.0", "Accept": "application/json"},
                        timeout=55,
                    )
                    response.raise_for_status()
                    payload = response.json()
                    break
                except Exception as exc:
                    last_exc = exc
            if payload is None:
                raise RuntimeError(f"Overpass context fetch failed: {last_exc}") from last_exc
            elements.extend(payload.get("elements", []))
        if cache_path is not None:
            cache_path.parent.mkdir(parents=True, exist_ok=True)
            cache_path.write_text(json.dumps({"elements": elements}), encoding="utf-8")

    building_features: list[dict[str, Any]] = []
    road_features: list[dict[str, Any]] = []
    railway_features: list[dict[str, Any]] = []
    source_height_count = 0
    study_osm_heights: dict[str, dict[str, Any]] = {}

    # Load study buildings to check whether any OSM height tags match study footprints
    study_buildings_fc = json.loads(study_buildings_path.read_text(encoding="utf-8"))
    study_blds_m = [
        (f["properties"]["building_id"], shapely.make_valid(_project(shape(f["geometry"]), TO_METRES)))
        for f in study_buildings_fc["features"]
    ]

    for el in elements:
        tags = el.get("tags") or {}
        geom_pts = el.get("geometry") or []
        if len(geom_pts) < 2:
            continue
        coords = [(pt["lon"], pt["lat"]) for pt in geom_pts]

        if "building" in tags:
            if len(coords) < 4:
                continue
            if coords[0] != coords[-1]:
                coords.append(coords[0])
            poly_wgs = shapely.make_valid(Polygon(coords))
            if poly_wgs.is_empty or poly_wgs.geom_type not in ("Polygon", "MultiPolygon"):
                continue
            poly_m = shapely.make_valid(_project(poly_wgs, TO_METRES))
            height_m, height_source = _parse_height_m(tags)

            # Record any source-derived OSM heights intersecting study-area footprints
            if height_source != "Illustrative 4 m assumption" and poly_m.intersects(study_geom_m):
                for b_id, b_geom in study_blds_m:
                    if b_geom.intersects(poly_m):
                        inter = b_geom.intersection(poly_m).area
                        if inter / max(1.0, min(b_geom.area, poly_m.area)) >= 0.35:
                            study_osm_heights[b_id] = {
                                "height_m": height_m,
                                "height_source": height_source,
                                "osm_way_id": el["id"],
                            }

            outside_m = poly_m.difference(study_geom_m).intersection(context_box_m)
            if outside_m.is_empty or outside_m.area < 12.0:
                continue
            outside_wgs = shapely.set_precision(_project(outside_m, TO_WGS84), 1e-7)
            if outside_wgs.is_empty or outside_wgs.geom_type not in ("Polygon", "MultiPolygon"):
                continue
            if height_source != "Illustrative 4 m assumption":
                source_height_count += 1
            building_features.append(
                {
                    "type": "Feature",
                    "properties": {
                        "context_id": f"OSM_BLD_{el['id']}",
                        "osm_way_id": el["id"],
                        "building": str(tags.get("building", "yes")),
                        "area_m2": round(outside_m.area, 2),
                        "height_m": height_m,
                        "height_source": height_source,
                        "is_study_area": False,
                    },
                    "geometry": mapping(outside_wgs),
                }
            )
        elif "railway" in tags:
            rw_type = str(tags.get("railway", ""))
            if rw_type not in ("rail", "light_rail", "subway", "narrow_gauge"):
                continue
            line_wgs = LineString(coords).intersection(context_box_wgs)
            if line_wgs.is_empty:
                continue
            railway_features.append(
                {
                    "type": "Feature",
                    "properties": {
                        "osm_way_id": el["id"],
                        "railway": rw_type,
                        "name": tags.get("name"),
                    },
                    "geometry": mapping(shapely.set_precision(line_wgs, 1e-7)),
                }
            )
        elif "highway" in tags:
            hw_type = str(tags.get("highway", ""))
            if hw_type in ("steps", "proposed", "construction"):
                continue
            line_wgs = LineString(coords).intersection(context_box_wgs)
            if line_wgs.is_empty:
                continue
            road_features.append(
                {
                    "type": "Feature",
                    "properties": {
                        "osm_way_id": el["id"],
                        "highway": hw_type,
                        "name": tags.get("name"),
                        "lanes": tags.get("lanes"),
                    },
                    "geometry": mapping(shapely.set_precision(line_wgs, 1e-7)),
                }
            )

    output_dir.mkdir(parents=True, exist_ok=True)
    (output_dir / "context_buildings.geojson").write_text(
        json.dumps({"type": "FeatureCollection", "features": building_features}), encoding="utf-8"
    )
    (output_dir / "context_roads.geojson").write_text(
        json.dumps({"type": "FeatureCollection", "features": road_features}), encoding="utf-8"
    )
    (output_dir / "context_railways.geojson").write_text(
        json.dumps({"type": "FeatureCollection", "features": railway_features}), encoding="utf-8"
    )
    (output_dir / "study_osm_heights.json").write_text(
        json.dumps(study_osm_heights, indent=2), encoding="utf-8"
    )

    provenance = {
        "schema_version": "1.0",
        "source_name": "OpenStreetMap via Overpass API",
        "source_url": "https://www.openstreetmap.org/copyright",
        "license": "Open Database License (ODbL 1.0)",
        "attribution": "© OpenStreetMap contributors",
        "retrieved_at": datetime.now(timezone.utc).isoformat(),
        "crs": "EPSG:4326",
        "metric_crs": METRIC_CRS,
        "context_buffer_m": buffer_m,
        "bounds_wgs84": [round(v, 7) for v in (bw, bs, be, bn)],
        "counts": {
            "context_buildings": len(building_features),
            "context_buildings_with_osm_height": source_height_count,
            "study_buildings_matched_osm_height": len(study_osm_heights),
            "context_roads": len(road_features),
            "context_railways": len(railway_features),
        },
        "limitations": [
            "Surrounding OSM buildings are clipped outside the Kumbhar Wada boundary and remain unchanged during optimization.",
            "OSM building coverage and height/levels tags vary in completeness; untagged structures use an illustrative 4 m assumption.",
        ],
    }
    (output_dir / "context.provenance.json").write_text(json.dumps(provenance, indent=2), encoding="utf-8")
    return provenance
