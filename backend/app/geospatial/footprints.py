"""Bounded acquisition and clipping of Google Open Buildings V3 polygons.

Only S2 level-4 shards whose published tile geometry intersects the supplied
study-area boundary are downloaded. Output features are building detections,
not households, addresses, legal parcels, or occupancy records.
"""
from __future__ import annotations

import csv
import gzip
import hashlib
import json
import math
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import geopandas as gpd
import requests
from shapely import make_valid
from shapely.geometry import GeometryCollection, MultiPolygon, Polygon
from shapely.ops import unary_union
from shapely import wkt


OPEN_BUILDINGS_ROOT = "https://storage.googleapis.com/open-buildings-data/v3"
SCORE_THRESHOLDS_URL = f"{OPEN_BUILDINGS_ROOT}/score_thresholds_s2_level_4.csv"
POLYGON_SHARD_ROOT = f"{OPEN_BUILDINGS_ROOT}/polygons_s2_level_4_gzip"
DATASET_VERSION = "Open Buildings V3"
LICENSE = "CC BY 4.0"
USER_AGENT = "PUNARNIRMAN-geospatial-pilot/0.1 (research data acquisition)"


def _polygonal(geometry: Any) -> list[Polygon]:
    if isinstance(geometry, Polygon):
        return [geometry]
    if isinstance(geometry, MultiPolygon):
        return list(geometry.geoms)
    if isinstance(geometry, GeometryCollection):
        parts = []
        for child in geometry.geoms:
            parts.extend(_polygonal(child))
        return parts
    return []


def _intersecting_shards(boundary_geometry, session: requests.Session) -> list[dict[str, Any]]:
    response = session.get(SCORE_THRESHOLDS_URL, timeout=(10, 60))
    response.raise_for_status()
    rows = csv.DictReader(response.text.splitlines())
    selected = []
    for row in rows:
        token = row.get("s2_token")
        cell_wkt = row.get("geometry")
        if not token or not cell_wkt:
            continue
        try:
            cell_geometry = wkt.loads(cell_wkt)
        except Exception as exc:
            raise ValueError(f"Invalid S2 tile geometry in score-threshold file for token {token}") from exc
        if cell_geometry.intersects(boundary_geometry):
            selected.append(row)
    return selected


def _precision_threshold(row: dict[str, Any], precision_target: str) -> tuple[float, str]:
    if precision_target == "published_min":
        return 0.65, "published_minimum"
    field = f"confidence_threshold_{precision_target}%_precision"
    raw = row.get(field)
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return 0.65, "fallback_published_minimum_threshold_missing"
    if not math.isfinite(value) or not 0.65 <= value <= 1.0:
        return 0.65, "fallback_published_minimum_threshold_invalid"
    return value, field


def _download_shard(
    url: str,
    destination: Path,
    *,
    session: requests.Session,
    remaining_bytes: int,
) -> int:
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.is_file() and destination.stat().st_size > 0:
        size = destination.stat().st_size
        if size > remaining_bytes:
            raise ValueError(f"Cached shard {destination.name} exceeds remaining download budget")
        return size

    temporary = destination.with_suffix(destination.suffix + ".part")
    downloaded = 0
    try:
        with session.get(url, stream=True, timeout=(15, 180)) as response:
            response.raise_for_status()
            declared = response.headers.get("Content-Length")
            if declared and int(declared) > remaining_bytes:
                raise ValueError(
                    f"Shard {destination.name} is larger than the remaining download budget"
                )
            with temporary.open("wb") as output:
                for chunk in response.iter_content(chunk_size=1024 * 1024):
                    if not chunk:
                        continue
                    downloaded += len(chunk)
                    if downloaded > remaining_bytes:
                        raise ValueError(
                            f"Download budget exceeded while retrieving {destination.name}"
                        )
                    output.write(chunk)
        if downloaded == 0:
            raise ValueError(f"Downloaded empty shard: {url}")
        os.replace(temporary, destination)
        return downloaded
    finally:
        if temporary.exists():
            temporary.unlink()


def download_google_open_buildings(
    boundary_path: Path,
    output_path: Path,
    *,
    cache_dir: Path = Path("data/raw/open_buildings_v3"),
    precision_target: str = "90",
    max_total_download_mb: int = 1000,
    request_session: requests.Session | None = None,
) -> dict[str, Any]:
    """Download intersecting Google Open Buildings S2 shards and clip footprints.

    precision_target accepts "80", "85", "90", or "published_min". Google
    publishes cell-specific score thresholds estimated to achieve those
    precision levels; they are model-derived estimates, not guarantees.

    max_total_download_mb bounds new and cached shard bytes used in this run.
    """
    if precision_target not in {"80", "85", "90", "published_min"}:
        raise ValueError("precision_target must be 80, 85, 90, or published_min")
    if max_total_download_mb < 1:
        raise ValueError("max_total_download_mb must be at least 1")

    boundary_path = Path(boundary_path)
    output_path = Path(output_path)
    cache_dir = Path(cache_dir)
    if not boundary_path.is_file():
        raise FileNotFoundError(f"Study boundary not found: {boundary_path}")

    boundary_frame = gpd.read_file(boundary_path)
    if boundary_frame.empty or boundary_frame.crs is None:
        raise ValueError("Study boundary must be non-empty and have a declared CRS")
    boundary_wgs84 = boundary_frame.to_crs("EPSG:4326")
    boundary_geometry = unary_union(boundary_wgs84.geometry)
    if boundary_geometry.is_empty or not boundary_geometry.is_valid:
        boundary_geometry = make_valid(boundary_geometry)
    boundary_parts = _polygonal(boundary_geometry)
    if not boundary_parts:
        raise ValueError("Study boundary must contain valid polygon geometry")
    boundary_geometry = unary_union(boundary_parts)
    minx, miny, maxx, maxy = boundary_geometry.bounds

    session = request_session or requests.Session()
    session.headers.update({"User-Agent": USER_AGENT})
    selected_shards = _intersecting_shards(boundary_geometry, session)
    if not selected_shards:
        raise ValueError("No Google Open Buildings S2 level-4 shard intersects the study boundary")

    maximum_bytes = max_total_download_mb * 1024 * 1024
    used_bytes = 0
    output_features = []
    shard_summaries = []

    for shard in selected_shards:
        token = shard["s2_token"]
        filename = f"{token}_buildings.csv.gz"
        url = f"{POLYGON_SHARD_ROOT}/{filename}"
        local_path = cache_dir / filename
        size = _download_shard(
            url, local_path, session=session,
            remaining_bytes=maximum_bytes - used_bytes,
        )
        used_bytes += size
        confidence_threshold, threshold_source = _precision_threshold(shard, precision_target)
        shard_rows = 0
        confidence_rows = 0
        bbox_candidates = 0
        intersecting_features = 0

        # A modest centroid bbox padding avoids parsing most unrelated WKT rows
        # in large S2 shards while retaining footprints that cross the AOI edge.
        pad_degrees = 0.01
        with gzip.open(local_path, "rt", encoding="utf-8", newline="") as compressed:
            reader = csv.DictReader(compressed)
            required_columns = {
                "latitude", "longitude", "area_in_meters", "confidence",
                "geometry", "full_plus_code",
            }
            if not required_columns.issubset(set(reader.fieldnames or [])):
                raise ValueError(f"Unexpected Google Open Buildings CSV schema in {filename}")
            for row in reader:
                shard_rows += 1
                try:
                    latitude = float(row["latitude"])
                    longitude = float(row["longitude"])
                    confidence = float(row["confidence"])
                except (TypeError, ValueError):
                    continue
                if confidence < confidence_threshold:
                    continue
                confidence_rows += 1
                if not (minx - pad_degrees <= longitude <= maxx + pad_degrees
                        and miny - pad_degrees <= latitude <= maxy + pad_degrees):
                    continue
                bbox_candidates += 1
                try:
                    footprint = wkt.loads(row["geometry"])
                except Exception:
                    continue
                if footprint.is_empty:
                    continue
                if not footprint.is_valid:
                    footprint = make_valid(footprint)
                clipped_parts = []
                for polygon in _polygonal(footprint):
                    clipped = polygon.intersection(boundary_geometry)
                    clipped_parts.extend(
                        part for part in _polygonal(clipped)
                        if not part.is_empty and part.area > 0
                    )
                if clipped_parts:
                    # Preserve one output feature per source footprint, even
                    # when clipping creates a MultiPolygon intersection.
                    clipped_footprint = unary_union(clipped_parts)
                    source_area = float(row["area_in_meters"])
                    geometry_digest = hashlib.sha256(clipped_footprint.normalize().wkb).hexdigest()[:16]
                    source_key = row.get("full_plus_code") or f"row-{shard_rows}"
                    feature_id = f"GBV3_{token}_{source_key}_{geometry_digest}"
                    output_features.append({
                        "building_id": feature_id,
                        "source": "Google Open Buildings V3",
                        "s2_token": token,
                        "confidence": confidence,
                        "source_area_m2": source_area,
                        "full_plus_code": row.get("full_plus_code"),
                        "geometry": clipped_footprint,
                    })
                    intersecting_features += 1

        shard_summaries.append({
            "s2_token": token,
            "file": filename,
            "url": url,
            "downloaded_bytes": size,
            "rows_scanned": shard_rows,
            "rows_passing_confidence_threshold": confidence_rows,
            "centroid_bbox_candidates": bbox_candidates,
            "clipped_footprint_features": intersecting_features,
            "confidence_threshold": confidence_threshold,
            "confidence_threshold_source": threshold_source,
        })

    if not output_features:
        raise ValueError(
            "No building polygons intersected the study area at the selected confidence threshold"
        )

    footprints = gpd.GeoDataFrame(output_features, geometry="geometry", crs="EPSG:4326")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    footprints["clipped_area_m2"] = footprints.to_crs("EPSG:32643").geometry.area
    footprints.to_file(output_path, driver="GeoJSON")

    manifest = {
        "schema_version": "1.0",
        "dataset": DATASET_VERSION,
        "source_url": "https://sites.research.google/open-buildings/",
        "source_data_url": OPEN_BUILDINGS_ROOT,
        "s2_index_url": SCORE_THRESHOLDS_URL,
        "retrieved_at": datetime.now(timezone.utc).isoformat(),
        "inference_date": "2023-05",
        "license": LICENSE,
        "attribution": "Google Research, Open Buildings V3",
        "geometry_crs": "EPSG:4326",
        "area_calculation_crs": "EPSG:32643",
        "study_boundary_file": boundary_path.name,
        "precision_target": precision_target,
        "precision_threshold_note": (
            "Cell-specific confidence thresholds are Google's estimated thresholds "
            "for the selected precision target, not a guarantee of local precision."
        ),
        "max_total_download_mb": max_total_download_mb,
        "downloaded_and_cached_bytes": used_bytes,
        "selected_s2_shards": shard_summaries,
        "feature_count": len(footprints),
        "output_file": output_path.name,
        "limitations": [
            "Model-inferred building footprints, not cadastral or legal building records",
            "Coverage and detection quality vary by location",
            "Building detections are not household counts or occupancy records",
            "No household identity, tenure, eligibility, income, or livelihood attributes are supplied",
            "Centroid prefilter uses a 0.01 degree buffer before exact polygon intersection",
        ],
    }
    manifest_path = output_path.with_suffix(".provenance.json")
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest
