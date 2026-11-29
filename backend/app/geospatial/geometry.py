"""Geometry validation and study-area preparation.

The input boundary must be a real, source-documented polygon layer. This
module repairs topology, dissolves overlaps, and writes a bounded GeoJSON.
It does not invent a boundary or assert legal redevelopment permission.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass
import hashlib
import json
from pathlib import Path
from typing import Any

import geopandas as gpd
from shapely import make_valid, union_all
from shapely.geometry import GeometryCollection, MultiPolygon, Polygon


DEFAULT_METRIC_CRS = "EPSG:32643"
OUTPUT_CRS = "EPSG:4326"


@dataclass(frozen=True)
class StudyAreaManifest:
    """Local geospatial manifest; not a replacement for Shrikar's Scenario schema."""

    schema_version: str
    study_area_id: str
    source_boundary_file: str
    boundary_geojson: str
    input_crs: str
    output_crs: str
    metric_crs: str
    area_m2: float
    bounds_wgs84: tuple[float, float, float, float]
    input_feature_count: int
    repaired_feature_count: int
    discarded_non_polygon_count: int
    geometry_type: str
    geometry_sha256: str
    provenance_status: str


def _polygon_parts(geometry: Any) -> list[Polygon]:
    """Extract polygonal components while ignoring non-area components."""
    if isinstance(geometry, Polygon):
        return [geometry]
    if isinstance(geometry, MultiPolygon):
        return list(geometry.geoms)
    if isinstance(geometry, GeometryCollection):
        parts: list[Polygon] = []
        for child in geometry.geoms:
            parts.extend(_polygon_parts(child))
        return parts
    return []


def _dissolve_valid_polygons(
    layer: gpd.GeoDataFrame,
) -> tuple[Polygon | MultiPolygon, int, int]:
    if layer.crs is None:
        raise ValueError("Boundary input must declare its source CRS")
    if layer.empty or "geometry" not in layer:
        raise ValueError("Boundary input contains no geometries")

    polygons: list[Polygon] = []
    repaired_count = 0
    discarded_count = 0

    for geometry in layer.geometry:
        if geometry is None or geometry.is_empty:
            discarded_count += 1
            continue
        if not geometry.is_valid:
            geometry = make_valid(geometry)
            repaired_count += 1
        parts = [part for part in _polygon_parts(geometry) if not part.is_empty and part.area > 0]
        if not parts:
            discarded_count += 1
            continue
        polygons.extend(parts)

    if not polygons:
        raise ValueError("Boundary layer has no usable polygonal geometry")

    dissolved = union_all(polygons)
    if not dissolved.is_valid:
        dissolved = make_valid(dissolved)
        repaired_count += 1

    final_parts = _polygon_parts(dissolved)
    if not final_parts:
        raise ValueError("Boundary repair did not produce polygonal geometry")
    dissolved = union_all(final_parts)
    if dissolved.is_empty or not dissolved.is_valid:
        raise ValueError("Boundary geometry remains empty or invalid after repair")
    if not isinstance(dissolved, (Polygon, MultiPolygon)):
        raise ValueError(f"Expected Polygon or MultiPolygon, got {dissolved.geom_type}")

    return dissolved, repaired_count, discarded_count


def prepare_study_area(
    boundary_path: Path,
    output_dir: Path,
) -> StudyAreaManifest:
    """Validate and prepare a real boundary file for downstream GIS processing.

    The source file must contain polygonal geometry and a declared CRS.
    Metric area is computed in EPSG:32643, not directly from longitude/latitude.
    """
    boundary_path = Path(boundary_path)
    output_dir = Path(output_dir)
    if not boundary_path.is_file():
        raise FileNotFoundError(f"Study-area boundary file not found: {boundary_path}")

    layer = gpd.read_file(boundary_path)
    if layer.crs is None:
        raise ValueError("Boundary input must declare its source CRS")
    input_crs = layer.crs.to_string()
    input_feature_count = len(layer)

    dissolved, repaired_count, discarded_count = _dissolve_valid_polygons(layer)
    normalized = gpd.GeoDataFrame(
        {"feature_id": ["DHARAVI_STUDY_AREA"]},
        geometry=[dissolved],
        crs=layer.crs,
    ).to_crs(OUTPUT_CRS)

    metric_geometry = normalized.to_crs(DEFAULT_METRIC_CRS).geometry.iloc[0]
    area_m2 = float(metric_geometry.area)
    if not area_m2 > 0:
        raise ValueError("Prepared study area must have positive area")

    normalized_geometry = normalized.geometry.iloc[0]
    canonical_geometry = normalized_geometry.normalize()
    geometry_hash = hashlib.sha256(canonical_geometry.wkb).hexdigest()
    study_area_id = f"STUDY_{geometry_hash[:12].upper()}"

    bounds = tuple(float(value) for value in normalized.total_bounds)
    output_dir.mkdir(parents=True, exist_ok=True)
    boundary_output = output_dir / "boundary.geojson"
    normalized.to_file(boundary_output, driver="GeoJSON")

    # Source metadata is deliberately not fabricated from the filename.
    sidecar = boundary_path.with_suffix(".provenance.json")
    provenance_status = "sidecar_present_unvalidated" if sidecar.is_file() else "metadata_required"

    manifest = StudyAreaManifest(
        schema_version="1.0",
        study_area_id=study_area_id,
        source_boundary_file=boundary_path.name,
        boundary_geojson=boundary_output.name,
        input_crs=input_crs,
        output_crs=OUTPUT_CRS,
        metric_crs=DEFAULT_METRIC_CRS,
        area_m2=area_m2,
        bounds_wgs84=bounds,  # west, south, east, north
        input_feature_count=input_feature_count,
        repaired_feature_count=repaired_count,
        discarded_non_polygon_count=discarded_count,
        geometry_type=normalized_geometry.geom_type,
        geometry_sha256=geometry_hash,
        provenance_status=provenance_status,
    )

    manifest_path = output_dir / "study_area_manifest.json"
    manifest_path.write_text(
        json.dumps(asdict(manifest), indent=2),
        encoding="utf-8",
    )
    return manifest
