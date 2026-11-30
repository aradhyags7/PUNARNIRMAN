"""Prepare display geometry in metre-based UTM Zone 43N."""

from __future__ import annotations

import math
from dataclasses import dataclass

import shapely
import numpy as np
from pyproj import Transformer
from shapely.affinity import rotate
from shapely.geometry import MultiPolygon, Polygon, box, mapping, shape
from shapely.ops import unary_union
from shapely.strtree import STRtree

METRIC_CRS = "EPSG:32643"
TO_METRES = Transformer.from_crs("EPSG:4326", METRIC_CRS, always_xy=True)
TO_LONGITUDE_LATITUDE = Transformer.from_crs(METRIC_CRS, "EPSG:4326", always_xy=True)


@dataclass(frozen=True)
class EnvelopeRules:
    setback_m: float = 2.5
    road_buffer_m: float = 3.0
    spacing_m: float = 5.0
    max_coverage: float = 0.45
    floor_height_m: float = 3.2
    numerical_tolerance_m: float = 0.01


def project(geometry, transformer=TO_METRES):
    return shapely.transform(geometry, transformer.transform, interleaved=False)


def polygons(geometry):
    if isinstance(geometry, Polygon):
        return [geometry] if not geometry.is_empty else []
    if hasattr(geometry, "geoms"):
        return [polygon for part in geometry.geoms for polygon in polygons(part)]
    return []


def projected_blocks(features):
    result = {}
    for feature in features:
        key = feature["properties"]["block_id"]
        if key in result:
            raise ValueError(f"Duplicate redevelopment block {key}")
        polygon = unary_union(polygons(shapely.make_valid(project(shape(feature["geometry"])))))
        if not isinstance(polygon, (Polygon, MultiPolygon)) or polygon.is_empty:
            raise ValueError(f"Redevelopment block {key} has no valid polygonal area")
        result[key] = polygon
    return result


def road_exclusions(features, rules: EnvelopeRules):
    lines = [project(shape(feature["geometry"])) for feature in features]
    return unary_union(lines).buffer(rules.road_buffer_m)


def _orientation(geometry) -> float:
    coordinates = tuple(geometry.minimum_rotated_rectangle.exterior.coords)
    first, second = max(
        zip(coordinates[:-1], coordinates[1:], strict=True),
        key=lambda edge: math.dist(*edge),
    )
    return math.degrees(math.atan2(second[1] - first[1], second[0] - first[0])) % 180


def _pack(region, area: float, count: int, rules: EnvelopeRules):
    # Test a short bar and two progressively slimmer bars in each site orientation.
    for angle in (_orientation(region), 0.0, 45.0, 90.0, 135.0):
        origin = tuple(region.centroid.coords[0])
        rotated = rotate(region, -angle, origin=origin)
        shapely.prepare(rotated)
        west, south, east, north = rotated.bounds
        for aspect in (1.5, 1.0, 2.15, 2.65, 1 / 1.5, 1 / 2.15, 1 / 2.65):
            width = math.sqrt(area * aspect / count)
            depth = area / count / width
            if min(width, depth) < 6.5 or max(width, depth) > 33:
                continue
            if east - west < width or north - south < depth:
                continue
            stride = 1.6
            xs = west + stride * np.arange(1 + int((east - west - width) / stride))
            ys = south + stride * np.arange(1 + int((north - south - depth) / stride))
            x_values, y_values = np.meshgrid(xs, ys, indexing="ij")
            candidates = shapely.box(x_values.ravel(), y_values.ravel(), x_values.ravel() + width, y_values.ravel() + depth)
            candidates = candidates[shapely.covers(rotated, candidates)]
            order = np.argsort(shapely.distance(shapely.centroid(candidates), rotated.centroid), kind="stable")
            candidates = candidates[order]
            # A central anchor gives one building breathing room. Try several anchors for multiple buildings.
            for first in range(min(24, len(candidates))):
                occupied = [candidates[first]]
                for candidate in candidates:
                    if len(occupied) == count:
                        break
                    if all(candidate.distance(item) >= rules.spacing_m + 0.03 for item in occupied):
                        occupied.append(candidate)
                if len(occupied) == count:
                    return [rotate(item, angle, origin=origin) for item in occupied]
    return []


def _clipped_building(region, target: float):
    """Fit one clipped bar to a small irregular plot if rectangles cannot fit."""
    for component in sorted(polygons(region), key=lambda item: item.area, reverse=True):
        if component.area < target:
            continue
        angle = _orientation(component)
        center = component.centroid
        origin = (center.x, center.y)
        aligned = rotate(component, -angle, origin=origin)
        west, south, east, north = aligned.bounds
        low, high = 0.0, 2 * math.hypot(east - west, north - south)
        for _ in range(30):
            ruler = (high + low) / 2
            clipped = aligned.intersection(box(center.x - ruler, center.y - ruler / 1.6, center.x + ruler, center.y + ruler / 1.6))
            if clipped.area < target:
                low = ruler
            else:
                high = ruler
        if isinstance(clipped, Polygon) and not clipped.interiors and 4 * math.pi * clipped.area / clipped.length**2 >= 0.44:
            return [rotate(clipped, angle, origin=origin)]
    return []


def build_layout(block, excluded, height_m: float, target_gfa: float, rules: EnvelopeRules, *,
                 forward=TO_METRES, inverse=TO_LONGITUDE_LATITUDE):
    """Return display envelopes and measured validation evidence, or an explicit issue."""
    floors = round(height_m / rules.floor_height_m)
    if floors < 1 or abs(height_m - floors * rules.floor_height_m) > rules.numerical_tolerance_m:
        return [], {"status": "unavailable", "reason": "Height and the configured floor spacing disagree."}
    target_footprint = target_gfa / floors
    if target_footprint > block.area * rules.max_coverage:
        return [], {"status": "unavailable", "reason": "Required footprint exceeds the assumed ground coverage limit."}
    # The margin absorbs rounding and reprojection. Validate the exported geometry as a separate step.
    region = block.buffer(-rules.setback_m - 0.03).difference(excluded.buffer(0.03))
    if region.area < target_footprint:
        return [], {"status": "unavailable", "reason": "Usable area after setbacks and mapped road buffers is too small."}
    preferred = max(1, min(6, math.ceil(target_footprint / 245)))
    counts = sorted(range(1, 9), key=lambda count: (abs(count - preferred), count))
    for count in counts:
        result = _pack(region, target_footprint, count, rules)
        if result:
            break
    else:
        result = _clipped_building(region, target_footprint)
    if not result:
        return [], {"status": "unavailable", "reason": "No layout fits the assumed setbacks, building spacing and footprint target."}

    exported = [mapping(shapely.set_precision(project(item, inverse), 0.000000001)) for item in result]
    actual = [project(shape(item), forward) for item in exported]
    safe_block = block.buffer(-rules.setback_m + rules.numerical_tolerance_m)
    tolerance = rules.numerical_tolerance_m
    total_area = sum(item.area for item in actual)
    actual_gfa = total_area * floors
    pairs = [(item, other) for index, item in enumerate(actual) for other in actual[:index]]
    if (
        any(not item.is_valid or item.is_empty or not safe_block.covers(item) or item.intersects(excluded) for item in actual)
        or any(item.intersects(other) or item.distance(other) < rules.spacing_m - tolerance for item, other in pairs)
        or total_area > block.area * rules.max_coverage + tolerance
        or abs(actual_gfa - target_gfa) > target_gfa * 0.001
    ):
        return [], {"status": "unavailable", "reason": "The exported envelopes failed geometric validation."}
    return list(zip(exported, (round(item.area, 4) for item in actual), strict=True)), {
        "status": "validated", "floors": floors, "footprint_area_m2": round(total_area, 3),
        "gross_floor_area_m2": round(actual_gfa, 3), "gfa_difference_m2": round(actual_gfa - target_gfa, 3),
        "coverage_percent": round(100 * total_area / block.area, 2),
    }


def existing_context(features, blocks):
    """Give each whole footprint one block owner by maximum area intersection."""
    keys = sorted(blocks)
    owners = [blocks[key] for key in keys]
    index = STRtree(owners)
    result = {}
    for feature in features:
        props = feature["properties"]
        geometry = project(shape(feature["geometry"]))
        candidates = index.query(geometry, predicate="intersects")
        ranked = sorted(
            ((-geometry.intersection(owners[candidate]).area, keys[candidate]) for candidate in candidates)
        )
        block_id = ranked[0][1] if ranked and ranked[0][0] < 0 else None
        result[props["building_id"]] = {
            "block_id": block_id,
            "height_m": 4.0,
            "height_source": "Illustrative 4 m assumption",
        }
    return result
