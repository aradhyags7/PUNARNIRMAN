"""Retrieve and clip OpenStreetMap road geometries to a study boundary.

Roads are context layers only. OSM completeness varies and its geometry does
not establish land ownership, legal access, or redevelopment permission.
"""
from __future__ import annotations

from collections.abc import Sequence
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import geopandas as gpd
import requests
from shapely import make_valid, union_all
from shapely.geometry import GeometryCollection, LineString, MultiLineString, MultiPolygon, Polygon, mapping


OVERPASS_ENDPOINT = "https://overpass-api.de/api/interpreter"
OSM_ATTRIBUTION = "© OpenStreetMap contributors"
OSM_LICENSE = "Open Database License (ODbL) 1.0"


def _line_parts(geometry: Any) -> list[LineString]:
    if isinstance(geometry, LineString):
        return [geometry] if not geometry.is_empty and geometry.length > 0 else []
    if isinstance(geometry, MultiLineString):
        return [part for part in geometry.geoms if not part.is_empty and part.length > 0]
    if isinstance(geometry, GeometryCollection):
        parts: list[LineString] = []
        for child in geometry.geoms:
            parts.extend(_line_parts(child))
        return parts
    return []


def _polygon_parts(geometry: Any) -> list[Polygon]:
    if isinstance(geometry, Polygon):
        return [geometry] if not geometry.is_empty and geometry.area > 0 else []
    if isinstance(geometry, MultiPolygon):
        return [part for part in geometry.geoms if not part.is_empty and part.area > 0]
    if isinstance(geometry, GeometryCollection):
        parts: list[Polygon] = []
        for child in geometry.geoms:
            parts.extend(_polygon_parts(child))
        return parts
    return []


def _format_overpass_bbox_clause(bbox: tuple[float, float, float, float]) -> str:
    west, south, east, north = bbox
    if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
        raise ValueError("bbox must be a valid EPSG:4326 (west, south, east, north) extent")
    return f'way["highway"]({south:.7f},{west:.7f},{north:.7f},{east:.7f});'


def build_overpass_road_union_query(
    bboxes: Sequence[tuple[float, float, float, float]],
    *,
    timeout_seconds: int = 60,
) -> str:
    """Build a bounded Overpass query for one or more (west, south, east, north) bboxes."""
    if not bboxes:
        raise ValueError("At least one bbox is required to build an Overpass road query")
    if not 1 <= timeout_seconds <= 180:
        raise ValueError("timeout_seconds must be between 1 and 180")
    clauses = [_format_overpass_bbox_clause(bbox) for bbox in bboxes]
    if len(clauses) == 1:
        return f"[out:json][timeout:{timeout_seconds}];{clauses[0]}out geom;"
    joined = "\n".join(f"  {clause}" for clause in clauses)
    return f"[out:json][timeout:{timeout_seconds}];\n(\n{joined}\n);\nout geom;"


def build_overpass_road_query(
    bbox: tuple[float, float, float, float],
    *,
    timeout_seconds: int = 60,
) -> str:
    """Build a bounded Overpass query; bbox order is west,south,east,north."""
    return build_overpass_road_union_query([bbox], timeout_seconds=timeout_seconds)


def download_osm_roads(
    boundary_path: Path,
    output_path: Path,
    *,
    endpoint: str = OVERPASS_ENDPOINT,
    timeout_seconds: int = 60,
    request_session: requests.Session | None = None,
) -> dict[str, Any]:
    """Download highway ways by boundary bbox, clip them, and write GeoJSON."""
    boundary_path = Path(boundary_path)
    output_path = Path(output_path)
    if not boundary_path.is_file():
        raise FileNotFoundError(f"Study boundary not found: {boundary_path}")

    boundary_frame = gpd.read_file(boundary_path)
    if boundary_frame.empty or boundary_frame.crs is None:
        raise ValueError("Study boundary must be non-empty and have a declared CRS")
    boundary_wgs84 = boundary_frame.to_crs("EPSG:4326")
    boundary_geometry = union_all(boundary_wgs84.geometry)
    if not boundary_geometry.is_valid:
        boundary_geometry = make_valid(boundary_geometry)
    if boundary_geometry.is_empty:
        raise ValueError("Study boundary geometry is empty")

    polygon_parts = _polygon_parts(boundary_geometry)
    if not polygon_parts:
        raise ValueError("Study boundary geometry contains no valid polygons")
    component_bboxes = [
        tuple(float(value) for value in part.bounds)
        for part in polygon_parts
    ]
    west, south, east, north = (float(value) for value in boundary_wgs84.total_bounds)
    query = build_overpass_road_union_query(
        component_bboxes,
        timeout_seconds=timeout_seconds,
    )
    session = request_session or requests.Session()
    session.headers.update({
        "User-Agent": "PUNARNIRMAN-geospatial-pilot/0.1 (research data acquisition)",
    })
    response = session.post(
        endpoint,
        data={"data": query},
        timeout=(15, timeout_seconds + 15),
    )
    response.raise_for_status()
    payload = response.json()
    if not isinstance(payload, dict) or not isinstance(payload.get("elements"), list):
        raise ValueError("Overpass returned an unexpected response format")

    records = []
    seen_way_ids: set[str] = set()
    for element in payload["elements"]:
        if element.get("type") != "way":
            continue
        way_id = str(element.get("id", ""))
        if not way_id or way_id in seen_way_ids:
            continue
        seen_way_ids.add(way_id)
        coordinates = [
            (float(point["lon"]), float(point["lat"]))
            for point in element.get("geometry", [])
            if "lon" in point and "lat" in point
        ]
        if len(coordinates) < 2:
            continue
        line = LineString(coordinates)
        if not line.is_valid:
            line = make_valid(line)
        clipped = line.intersection(boundary_geometry)
        line_parts = _line_parts(clipped)
        if not line_parts:
            continue
        clipped_geometry = union_all(line_parts)
        tags = element.get("tags") or {}
        records.append({
            "osm_way_id": way_id,
            "road_id": f"OSM_WAY_{way_id}",
            "highway": tags.get("highway"),
            "name": tags.get("name"),
            "ref": tags.get("ref"),
            "surface": tags.get("surface"),
            "service": tags.get("service"),
            "bridge": tags.get("bridge"),
            "tunnel": tags.get("tunnel"),
            "oneway": tags.get("oneway"),
            "lanes": tags.get("lanes"),
            "access": tags.get("access"),
            "geometry": clipped_geometry,
        })

    if not records:
        raise ValueError("No OSM highway features intersected the study boundary")

    roads = gpd.GeoDataFrame(records, geometry="geometry", crs="EPSG:4326")
    roads = roads[~roads.geometry.is_empty & roads.geometry.is_valid].copy()
    if roads.empty:
        raise ValueError("OSM road features were invalid or empty after clipping")

    output_path.parent.mkdir(parents=True, exist_ok=True)
    roads.to_file(output_path, driver="GeoJSON")

    manifest = {
        "schema_version": "1.0",
        "dataset": "OpenStreetMap highway ways",
        "source_url": "https://www.openstreetmap.org/",
        "query_endpoint": endpoint,
        "license": OSM_LICENSE,
        "attribution": OSM_ATTRIBUTION,
        "retrieved_at": datetime.now(timezone.utc).isoformat(),
        "boundary_file": boundary_path.name,
        "query_bbox_epsg4326": [west, south, east, north],
        "query_component_bboxes_epsg4326": [list(bbox) for bbox in component_bboxes],
        "query_scope": (
            "highway ways intersecting the study-area per-polygon bounding boxes, "
            "then clipped to exact boundary geometry"
            if len(component_bboxes) > 1
            else "highway ways intersecting the study-area bounding box, then clipped to exact boundary geometry"
        ),
        "feature_count": len(roads),
        "output_file": output_path.name,
        "limitations": [
            "OSM road completeness and positional accuracy vary by location",
            "Road geometry does not establish legal right-of-way, parcel access, or land approval",
            "Only highway-tagged ways returned by the queried Overpass endpoint are included",
        ],
    }
    output_path.with_suffix(".provenance.json").write_text(
        json.dumps(manifest, indent=2),
        encoding="utf-8",
    )
    return manifest
