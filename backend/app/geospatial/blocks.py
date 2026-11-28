"""Generate stable computational redevelopment blocks from real GIS layers.

Grid cells are clipped to the study boundary, so the result is an explicit
computational partition, not a set of official cadastral or approved parcels.
Each building footprint feature is assigned to exactly one block by maximum
intersection area (stable block-ID tie-break).
"""
from __future__ import annotations

import hashlib
import json
import math
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
from shapely import make_valid, union_all
from shapely.geometry import GeometryCollection, MultiPolygon, Polygon


DEFAULT_METRIC_CRS = "EPSG:32643"
OUTPUT_CRS = "EPSG:4326"


def _polygon_parts(geometry: Any) -> list[Polygon]:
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


def _canonical_hash(geometry: Any) -> str:
    return hashlib.sha256(geometry.normalize().wkb).hexdigest()


def _load_polygon_union(path: Path, label: str) -> tuple[gpd.GeoDataFrame, Any]:
    if not path.is_file():
        raise FileNotFoundError(f"{label} file not found: {path}")
    frame = gpd.read_file(path)
    if frame.empty or frame.crs is None:
        raise ValueError(f"{label} layer must be non-empty and declare a CRS")

    pieces = []
    for geometry in frame.geometry:
        if geometry is None or geometry.is_empty:
            continue
        if not geometry.is_valid:
            geometry = make_valid(geometry)
        pieces.extend(part for part in _polygon_parts(geometry) if part.area > 0)
    if not pieces:
        raise ValueError(f"{label} layer contains no usable polygonal geometry")
    dissolved = union_all(pieces)
    if not dissolved.is_valid:
        dissolved = make_valid(dissolved)
        dissolved = union_all(_polygon_parts(dissolved))
    if dissolved.is_empty or not dissolved.is_valid:
        raise ValueError(f"{label} geometry is empty or invalid after repair")
    return frame, dissolved


def _make_partition(
    boundary,
    *,
    target_blocks: int,
    min_blocks: int,
    max_blocks: int,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    minx, miny, maxx, maxy = boundary.bounds
    width, height = maxx - minx, maxy - miny
    if width <= 0 or height <= 0:
        raise ValueError("Study boundary must have non-zero width and height")

    candidates: list[tuple[float, int, int, list[dict[str, Any]]]] = []
    for columns in range(1, max_blocks + 1):
        for rows in range(1, max_blocks + 1):
            if columns * rows > max_blocks * 2:
                continue
            dx, dy = width / columns, height / rows
            cells: list[dict[str, Any]] = []
            for row in range(rows):
                y_top = maxy - row * dy
                y_bottom = maxy - (row + 1) * dy
                for column in range(columns):
                    x_left = minx + column * dx
                    x_right = minx + (column + 1) * dx
                    cell = Polygon([
                        (x_left, y_bottom), (x_right, y_bottom),
                        (x_right, y_top), (x_left, y_top),
                    ])
                    clipped = boundary.intersection(cell)
                    if not clipped.is_valid:
                        clipped = make_valid(clipped)
                    parts = [part for part in _polygon_parts(clipped) if part.area > 0]
                    if not parts:
                        continue
                    clipped = union_all(parts)
                    cells.append({
                        "grid_row": row,
                        "grid_column": column,
                        "geometry": clipped,
                    })

            count = len(cells)
            if not min_blocks <= count <= max_blocks:
                continue
            areas = np.asarray([cell["geometry"].area for cell in cells], dtype=float)
            mean_area = float(areas.mean())
            coefficient_of_variation = float(areas.std() / mean_area) if mean_area else math.inf
            square_cell_penalty = abs(math.log(dx / dy))
            score = (
                abs(count - target_blocks)
                + 0.15 * coefficient_of_variation
                + 0.03 * square_cell_penalty
            )
            candidates.append((score, rows, columns, cells))

    if not candidates:
        raise ValueError(
            f"Could not partition this study area into {min_blocks}–{max_blocks} "
            "non-empty grid blocks. Use a different bounded pilot area or review "
            "its geometry; the function will not fabricate blocks."
        )

    candidates.sort(key=lambda item: (item[0], abs(len(item[3]) - target_blocks), item[1], item[2]))
    score, rows, columns, cells = candidates[0]
    # Stable order: north-to-south rows, then west-to-east columns.
    cells.sort(key=lambda item: (item["grid_row"], item["grid_column"]))
    for cell in cells:
        cell["block_id"] = f"DRH_{_canonical_hash(cell['geometry'])[:12].upper()}"
    return cells, {
        "rows": rows,
        "columns": columns,
        "target_blocks": target_blocks,
        "actual_blocks": len(cells),
        "selection_score": score,
        "area_uniformity_cv": float(
            np.std([cell["geometry"].area for cell in cells])
            / np.mean([cell["geometry"].area for cell in cells])
        ),
    }


def generate_redevelopment_blocks(
    boundary_path: Path,
    buildings_path: Path,
    output_path: Path,
    *,
    target_blocks: int = 15,
    min_blocks: int = 10,
    max_blocks: int = 25,
    metric_crs: str = DEFAULT_METRIC_CRS,
) -> dict[str, Any]:
    """Partition a prepared study boundary and assign building footprints.

    Parameters
    ----------
    boundary_path:
        Source-documented polygon boundary (GeoJSON/GPKG/SHP, any declared CRS).
    buildings_path:
        Polygon footprint layer with building features; each feature is a
        detector footprint record, not a household.
    output_path:
        Output block GeoJSON path.
    """
    if not 1 <= min_blocks <= target_blocks <= max_blocks <= 25:
        raise ValueError("Require 1 <= min_blocks <= target_blocks <= max_blocks <= 25")
    if min_blocks < 10:
        raise ValueError("Project block count must be at least 10")
    if target_blocks > 25:
        raise ValueError("Project block count must not exceed 25")

    from pyproj import CRS
    metric = CRS.from_user_input(metric_crs)
    if not metric.is_projected:
        raise ValueError("metric_crs must be a projected CRS for area calculations")

    boundary_frame, boundary_source = _load_polygon_union(Path(boundary_path), "Study boundary")
    buildings_path = Path(buildings_path)
    if not buildings_path.is_file():
        raise FileNotFoundError(f"Building footprint file not found: {buildings_path}")
    buildings_frame = gpd.read_file(buildings_path)
    if buildings_frame.empty or buildings_frame.crs is None:
        raise ValueError("Building footprint layer must be non-empty and declare a CRS")

    boundary = gpd.GeoSeries([boundary_source], crs=boundary_frame.crs).to_crs(metric_crs).iloc[0]
    if boundary.is_empty or boundary.area <= 0:
        raise ValueError("Projected study boundary must have positive area")

    cells, grid_selection = _make_partition(
        boundary,
        target_blocks=target_blocks,
        min_blocks=min_blocks,
        max_blocks=max_blocks,
    )
    block_geometries = [cell["geometry"] for cell in cells]
    block_ids = [cell["block_id"] for cell in cells]
    block_frame = gpd.GeoDataFrame(
        {
            "block_id": block_ids,
            "grid_row": [cell["grid_row"] for cell in cells],
            "grid_column": [cell["grid_column"] for cell in cells],
            "land_status": ["unknown"] * len(cells),
        },
        geometry=block_geometries,
        crs=metric_crs,
    )

    # Clip each source building to the study boundary and assign it once to
    # the block receiving the greatest intersection area.
    buildings_projected = buildings_frame.to_crs(metric_crs)
    source_id_field = next(
        (field for field in ("building_id", "id", "full_plus_code") if field in buildings_projected.columns),
        None,
    )
    source_records: list[tuple[str, Any]] = []
    seen_ids: set[str] = set()
    for position, row in buildings_projected.iterrows():
        geometry = row.geometry
        if geometry is None or geometry.is_empty:
            continue
        if not geometry.is_valid:
            geometry = make_valid(geometry)
        parts = _polygon_parts(geometry)
        if not parts:
            continue
        clipped = union_all(parts).intersection(boundary)
        clipped_parts = [part for part in _polygon_parts(clipped) if part.area > 0]
        if not clipped_parts:
            continue
        clipped = union_all(clipped_parts)

        supplied_id = row[source_id_field] if source_id_field else None
        if supplied_id is not None and str(supplied_id).strip():
            feature_id = str(supplied_id)
        else:
            feature_id = f"FP_{_canonical_hash(clipped)[:20].upper()}"
        if feature_id in seen_ids:
            # A repeated source identifier represents one source feature only.
            continue
        seen_ids.add(feature_id)
        source_records.append((feature_id, clipped))

    block_sindex = block_frame.sindex
    building_assignments: dict[str, list[tuple[str, Any]]] = {block_id: [] for block_id in block_ids}
    unassigned_footprints = 0
    for feature_id, footprint in source_records:
        candidates = block_sindex.query(footprint, predicate="intersects")
        intersections = []
        for candidate_index in candidates:
            intersection = footprint.intersection(block_geometries[int(candidate_index)])
            area = float(intersection.area)
            if area > 0:
                intersections.append((area, block_ids[int(candidate_index)], intersection))
        if not intersections:
            unassigned_footprints += 1
            continue
        intersections.sort(key=lambda item: (-item[0], item[1]))
        _, selected_block_id, clipped_to_block = intersections[0]
        building_assignments[selected_block_id].append((feature_id, clipped_to_block))

    block_records = []
    for cell, (_, block) in zip(cells, block_frame.iterrows()):
        assigned = building_assignments[cell["block_id"]]
        footprint_union = union_all([geometry for _, geometry in assigned]) if assigned else None
        footprint_area = float(footprint_union.area) if footprint_union is not None else 0.0
        area_m2 = float(block.geometry.area)
        block_records.append({
            "block_id": cell["block_id"],
            "grid_row": int(cell["grid_row"]),
            "grid_column": int(cell["grid_column"]),
            "land_status": "unknown",
            "partition_method": "boundary_clipped_grid",
            "area_m2": area_m2,
            "building_count": len(assigned),
            "building_footprint_area_m2": footprint_area,
            "building_coverage_ratio": min(1.0, footprint_area / area_m2) if area_m2 else 0.0,
            "geometry": block.geometry,
        })

    output_metric = gpd.GeoDataFrame(block_records, geometry="geometry", crs=metric_crs)
    partition_union = union_all(output_metric.geometry.tolist())
    uncovered_area = float(boundary.symmetric_difference(partition_union).area)
    overlap_excess = float(
        sum(geometry.area for geometry in output_metric.geometry)
        - partition_union.area
    )
    tolerance = max(0.01, float(boundary.area) * 1e-8)
    if uncovered_area > tolerance or overlap_excess > tolerance:
        raise ValueError(
            "Generated blocks do not form a valid non-overlapping cover of the study boundary "
            f"(uncovered={uncovered_area:.6f} m², overlap={overlap_excess:.6f} m²)"
        )

    output = output_metric.to_crs(OUTPUT_CRS)
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output.to_file(output_path, driver="GeoJSON")

    boundary_hash = _canonical_hash(boundary)
    manifest = {
        "schema_version": "1.0",
        "study_area_id": f"STUDY_{boundary_hash[:12].upper()}",
        "output_file": output_path.name,
        "geometry_crs": OUTPUT_CRS,
        "metric_crs": metric_crs,
        "partition_method": "boundary_clipped_grid",
        "partition_note": (
            "Computational grid cells clipped to the selected study boundary; "
            "not official cadastral parcels or statutory redevelopment blocks."
        ),
        "land_status_default": "unknown",
        "land_status_note": (
            "No land parcel is deemed legally available or approved from geospatial "
            "appearance. Scenario approval must be an explicit external assumption."
        ),
        "block_count": len(output),
        "building_footprint_feature_count": len(source_records),
        "assigned_building_footprint_feature_count": len(source_records) - unassigned_footprints,
        "unassigned_building_footprint_feature_count": unassigned_footprints,
        "building_count_semantics": (
            "Distinct source building-footprint features assigned once; not household or resident counts."
        ),
        "study_area_area_m2": float(boundary.area),
        "uncovered_area_m2": uncovered_area,
        "overlap_excess_area_m2": overlap_excess,
        "grid_selection": grid_selection,
        "retrieved_at": datetime.now(timezone.utc).isoformat(),
        "limitations": [
            "Grid cells are computational partitions, not official land parcels",
            "Building footprint detections are not household counts or occupancy records",
            "All parcels remain land_status=unknown until separately assessed",
            "No household eligibility, tenure, legal approval, structural safety, or land ownership is inferred",
        ],
    }
    manifest_path = output_path.with_suffix(".manifest.json")
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest
