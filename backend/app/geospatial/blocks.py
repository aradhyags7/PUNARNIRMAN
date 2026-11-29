"""Generate stable computational redevelopment blocks from real GIS layers.

Grid cells are clipped to the study boundary, so the result is an explicit
computational partition, not a set of official cadastral or approved parcels.
Each building footprint feature is assigned to exactly one block by maximum
intersection area (stable block-ID tie-break).
"""
from __future__ import annotations

from collections import deque
import hashlib
import json
import math
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
from shapely import STRtree, make_valid, union_all
from shapely.geometry import GeometryCollection, MultiPolygon, Point, Polygon, box
from shapely.prepared import prep


DEFAULT_METRIC_CRS = "EPSG:32643"
OUTPUT_CRS = "EPSG:4326"
PARTITION_METHODS = ("boundary_clipped_grid", "component_equal_area")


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


def _allocate_blocks_proportional(
    areas: list[float],
    total_blocks: int,
) -> list[int]:
    """Allocate total_blocks proportionally by area with at least 1 block per component."""
    component_count = len(areas)
    if component_count == 0:
        raise ValueError("At least one boundary component is required")
    if total_blocks < component_count:
        raise ValueError(
            f"Target block count ({total_blocks}) cannot be smaller than the number "
            f"of disconnected boundary components ({component_count})"
        )
    total_area = float(sum(areas))
    if total_area <= 0:
        raise ValueError("Total component area must be positive")

    exact = [total_blocks * (area / total_area) for area in areas]
    counts = [max(1, math.floor(value)) for value in exact]

    while sum(counts) > total_blocks:
        candidates = [idx for idx, count in enumerate(counts) if count > 1]
        if not candidates:
            raise ValueError("Cannot satisfy minimum one block per component within total_blocks")
        # Decrement the most over-allocated component deterministically.
        idx = max(candidates, key=lambda i: (counts[i] - exact[i], -areas[i], -i))
        counts[idx] -= 1

    while sum(counts) < total_blocks:
        idx = max(
            range(component_count),
            key=lambda i: (exact[i] - counts[i], areas[i], -i),
        )
        counts[idx] += 1

    return counts


def _isoperimetric_cost(polygon: Polygon) -> float:
    area = float(polygon.area)
    if area <= 0:
        return math.inf
    return float((polygon.length ** 2) / (4.0 * math.pi * area))


def _half_plane_boxes(
    bounds: tuple[float, float, float, float],
    normal_angle: float,
    offset: float,
) -> tuple[Polygon, Polygon]:
    """Build two huge adjacent rectangles split along dot(p, n) == offset."""
    minx, miny, maxx, maxy = bounds
    span = max(maxx - minx, maxy - miny, 1.0) * 10.0
    nx, ny = math.cos(normal_angle), math.sin(normal_angle)
    tx, ty = -ny, nx  # unit tangent along the cut line
    cx = (minx + maxx) * 0.5
    cy = (miny + maxy) * 0.5
    c_proj = cx * nx + cy * ny
    # Anchor the cut-line center near the polygon centroid projection.
    ox = cx + (offset - c_proj) * nx
    oy = cy + (offset - c_proj) * ny

    left_box = Polygon([
        (ox - tx * span, oy - ty * span),
        (ox + tx * span, oy + ty * span),
        (ox + tx * span - nx * span, oy + ty * span - ny * span),
        (ox - tx * span - nx * span, oy - ty * span - ny * span),
    ])
    right_box = Polygon([
        (ox - tx * span, oy - ty * span),
        (ox - tx * span + nx * span, oy - ty * span + ny * span),
        (ox + tx * span + nx * span, oy + ty * span + ny * span),
        (ox + tx * span, oy + ty * span),
    ])
    return left_box, right_box


def _single_valid_polygon(
    geometry: Any,
    *,
    max_holes: int,
    min_area: float,
) -> Polygon | None:
    if geometry is None or geometry.is_empty:
        return None
    if not geometry.is_valid:
        geometry = make_valid(geometry)
    part_eps = min(1e-6, max(1e-12, min_area * 0.1))
    parts = [part for part in _polygon_parts(geometry) if part.area > part_eps]
    if len(parts) != 1:
        return None
    poly = parts[0]
    if not poly.is_valid or poly.is_empty or poly.area < min_area:
        return None
    if len(poly.interiors) > max_holes:
        return None
    return poly


def _principal_mrr_angle(polygon: Polygon) -> float:
    mrr = polygon.minimum_rotated_rectangle
    coords = list(mrr.exterior.coords)
    if len(coords) < 5:
        return 0.0
    best_len = -1.0
    best_angle = 0.0
    for idx in range(4):
        dx = coords[idx + 1][0] - coords[idx][0]
        dy = coords[idx + 1][1] - coords[idx][1]
        length = math.hypot(dx, dy)
        if length > best_len:
            best_len = length
            best_angle = math.atan2(dy, dx)
    return best_angle


def _split_polygon_bsp(
    polygon: Polygon,
    k: int,
    footprint_centroids: list[tuple[float, float, float]],
    *,
    min_block_area: float,
) -> tuple[list[Polygon], str] | None:
    """Recursively split polygon into k contiguous Polygons via MRR-oriented BSP."""
    if k == 1:
        if not polygon.is_valid or polygon.is_empty or polygon.area < min_block_area:
            return None
        return [polygon], "bsp"

    k_left = k // 2
    k_right = k - k_left
    target_ratio = k_left / k
    target_left_area = float(polygon.area) * target_ratio
    parent_holes = len(polygon.interiors)
    bounds = polygon.bounds

    # Filter footprints by actual polygon membership (including boundary) for density scoring.
    prepared_polygon = prep(polygon)
    local_fps = [
        (x, y, area)
        for (x, y, area) in footprint_centroids
        if prepared_polygon.covers(Point(x, y))
    ]
    total_fp_area = sum(item[2] for item in local_fps)

    theta = _principal_mrr_angle(polygon)
    angle_offsets = (
        0.0,
        math.pi / 2.0,
        math.pi / 6.0,
        -math.pi / 6.0,
        math.pi / 3.0,
        -math.pi / 3.0,
        math.pi / 4.0,
        -math.pi / 4.0,
        math.pi / 12.0,
        -math.pi / 12.0,
    )

    exterior_coords = list(polygon.exterior.coords)
    best_candidate: tuple[float, float, Polygon, Polygon] | None = None

    for offset_rad in angle_offsets:
        phi = theta + offset_rad
        nx, ny = math.cos(phi), math.sin(phi)
        projs = [x * nx + y * ny for x, y in exterior_coords]
        low, high = min(projs), max(projs)
        if high <= low:
            continue

        for _ in range(36):
            mid = 0.5 * (low + high)
            left_box, _ = _half_plane_boxes(bounds, phi, mid)
            left_area = float(polygon.intersection(left_box).area)
            if left_area < target_left_area:
                low = mid
            else:
                high = mid

        cut_offset = 0.5 * (low + high)
        left_box, right_box = _half_plane_boxes(bounds, phi, cut_offset)
        left_poly = _single_valid_polygon(
            polygon.intersection(left_box),
            max_holes=parent_holes,
            min_area=min_block_area * k_left,
        )
        right_poly = _single_valid_polygon(
            polygon.intersection(right_box),
            max_holes=parent_holes,
            min_area=min_block_area * k_right,
        )
        if left_poly is None or right_poly is None:
            continue
        if len(left_poly.interiors) + len(right_poly.interiors) > parent_holes:
            continue
        area_conservation = abs((left_poly.area + right_poly.area) - polygon.area)
        if area_conservation > max(0.01, polygon.area * 1e-7):
            continue

        area_err = abs(left_poly.area - target_left_area) / max(target_left_area, 1e-9)
        if area_err > 0.05:
            continue
        compact_cost = 0.5 * (_isoperimetric_cost(left_poly) + _isoperimetric_cost(right_poly))
        if total_fp_area > 0:
            left_fp = sum(
                area
                for x, y, area in local_fps
                if (x * nx + y * ny) <= cut_offset
            )
            density_imbalance = abs((left_fp / total_fp_area) - target_ratio)
        else:
            density_imbalance = 0.0

        score = 10.0 * area_err + 0.15 * compact_cost + 0.5 * density_imbalance
        if best_candidate is None or score < best_candidate[0]:
            best_candidate = (score, phi, left_poly, right_poly)

    if best_candidate is None:
        return None

    _, _, left_poly, right_poly = best_candidate
    left_res = _split_polygon_bsp(
        left_poly, k_left, footprint_centroids, min_block_area=min_block_area,
    )
    if left_res is None:
        return None
    right_res = _split_polygon_bsp(
        right_poly, k_right, footprint_centroids, min_block_area=min_block_area,
    )
    if right_res is None:
        return None

    left_polys, left_method = left_res
    right_polys, right_method = right_res
    method = "bsp" if left_method == "bsp" and right_method == "bsp" else "bsp_with_fallback"
    return left_polys + right_polys, method


def _is_graph_connected(nodes: set[int], adj: dict[int, set[int]]) -> bool:
    if len(nodes) <= 1:
        return True
    start = min(nodes)
    visited = {start}
    queue = deque([start])
    while queue:
        cur = queue.popleft()
        for nxt in adj[cur]:
            if nxt in nodes and nxt not in visited:
                visited.add(nxt)
                queue.append(nxt)
    return len(visited) == len(nodes)


def _split_polygon_micromesh(
    polygon: Polygon,
    k: int,
    footprint_centroids: list[tuple[float, float, float]],
    *,
    min_block_area: float,
) -> list[Polygon]:
    """Fallback: partition a concave polygon via edge-adjacent micro-mesh region growing."""
    if k == 1:
        if not polygon.is_valid or polygon.is_empty or polygon.area < min_block_area:
            raise ValueError("Component polygon does not satisfy minimum valid area")
        return [polygon]

    minx, miny, maxx, maxy = polygon.bounds
    parent_holes = len(polygon.interiors)

    for scale_factor in (1.0, 0.7, 0.5):
        target_cells = max(140, k * 30)
        cell_size = max(1e-3, math.sqrt(polygon.area / target_cells) * scale_factor)
        cols = max(2, math.ceil((maxx - minx) / cell_size))
        rows = max(2, math.ceil((maxy - miny) / cell_size))
        xs = np.linspace(minx, maxx, cols + 1)
        ys = np.linspace(miny, maxy, rows + 1)
        micro_sliver_eps = min(1e-4, max(1e-12, float(polygon.area) * 1e-7))
        edge_eps = min(1e-5, max(1e-9, cell_size * 1e-4))

        micro_polys: list[Polygon] = []
        for r in range(rows):
            yb, yt = float(ys[r]), float(ys[r + 1])
            for c in range(cols):
                xl, xr = float(xs[c]), float(xs[c + 1])
                clipped = polygon.intersection(box(xl, yb, xr, yt))
                if clipped.is_empty:
                    continue
                if not clipped.is_valid:
                    clipped = make_valid(clipped)
                for part in _polygon_parts(clipped):
                    if part.area > micro_sliver_eps:
                        micro_polys.append(part)

        n = len(micro_polys)
        if n < k:
            continue

        # Build edge adjacency graph (shared 1D boundary > edge_eps, not corner points).
        adj: dict[int, set[int]] = {i: set() for i in range(n)}
        tree = STRtree(micro_polys)
        for i, poly_i in enumerate(micro_polys):
            for j in tree.query(poly_i, predicate="intersects"):
                j_int = int(j)
                if j_int <= i:
                    continue
                shared = poly_i.boundary.intersection(micro_polys[j_int].boundary)
                if float(shared.length) > edge_eps:
                    adj[i].add(j_int)
                    adj[j_int].add(i)

        if not _is_graph_connected(set(range(n)), adj):
            continue

        cell_areas = [float(p.area) for p in micro_polys]
        cell_centroids = [(float(p.centroid.x), float(p.centroid.y)) for p in micro_polys]
        cell_fps = [0.0] * n
        fp_tree = STRtree(micro_polys)
        prepared_polygon = prep(polygon)
        for fx, fy, farea in footprint_centroids:
            pt = Point(fx, fy)
            if prepared_polygon.covers(pt):
                for idx in fp_tree.query(pt, predicate="intersects"):
                    cell_fps[int(idx)] += farea
                    break

        target_area = polygon.area / k
        total_fp = sum(cell_fps)
        target_fp = total_fp / k if total_fp > 0 else 0.0

        # Deterministic farthest-first seed selection.
        first_seed = min(range(n), key=lambda i: (-cell_centroids[i][1], cell_centroids[i][0]))
        seeds = [first_seed]
        while len(seeds) < k:
            best_node = max(
                (i for i in range(n) if i not in seeds),
                key=lambda i: (
                    min(
                        math.hypot(
                            cell_centroids[i][0] - cell_centroids[s][0],
                            cell_centroids[i][1] - cell_centroids[s][1],
                        )
                        for s in seeds
                    ),
                    -i,
                ),
            )
            seeds.append(best_node)

        groups: list[set[int]] = [{s} for s in seeds]
        owner = [-1] * n
        for g_idx, s in enumerate(seeds):
            owner[s] = g_idx
        group_areas = [cell_areas[s] for s in seeds]
        group_fps = [cell_fps[s] for s in seeds]
        unassigned = set(range(n)) - set(seeds)

        # Connected region growing prioritized by area deficit.
        while unassigned:
            g_order = sorted(range(k), key=lambda g: (group_areas[g] / target_area, g))
            progressed = False
            for g in g_order:
                frontier = {
                    u
                    for m in groups[g]
                    for u in adj[m]
                    if u in unassigned
                }
                if not frontier:
                    continue
                # Prefer candidates that keep remaining unassigned graph connected or absorb tiny pockets cleanly.
                g_cx = sum(cell_centroids[m][0] * cell_areas[m] for m in groups[g]) / group_areas[g]
                g_cy = sum(cell_centroids[m][1] * cell_areas[m] for m in groups[g]) / group_areas[g]

                def _cand_key(u: int) -> tuple[float, int]:
                    rem = unassigned - {u}
                    # Avoid splitting unassigned nodes into components with no adjacent groups.
                    dist = math.hypot(cell_centroids[u][0] - g_cx, cell_centroids[u][1] - g_cy)
                    area_after = abs((group_areas[g] + cell_areas[u]) - target_area) / target_area
                    fp_term = (
                        abs((group_fps[g] + cell_fps[u]) - target_fp) / max(target_fp, 1.0)
                        if target_fp > 0
                        else 0.0
                    )
                    disconnect_penalty = 0.0 if _is_graph_connected(rem, adj) else 10.0
                    return (disconnect_penalty + area_after + 0.25 * fp_term + 0.002 * dist, u)

                chosen = min(frontier, key=_cand_key)
                groups[g].add(chosen)
                owner[chosen] = g
                group_areas[g] += cell_areas[chosen]
                group_fps[g] += cell_fps[chosen]
                unassigned.remove(chosen)
                progressed = True
                break
            if not progressed:
                break

        if unassigned:
            continue

        # Local boundary refinement: transfer boundary micro-cells to improve balance while preserving contiguity.
        for _ in range(3):
            improved = False
            for u in range(n):
                g1 = owner[u]
                if len(groups[g1]) <= 1:
                    continue
                neighbor_groups = {owner[v] for v in adj[u] if owner[v] != g1}
                if not neighbor_groups:
                    continue
                if not _is_graph_connected(groups[g1] - {u}, adj):
                    continue
                cur_cost_g1 = ((group_areas[g1] - target_area) / target_area) ** 2
                for g2 in sorted(neighbor_groups):
                    cur_cost_g2 = ((group_areas[g2] - target_area) / target_area) ** 2
                    new_a1 = group_areas[g1] - cell_areas[u]
                    new_a2 = group_areas[g2] + cell_areas[u]
                    if new_a1 < min_block_area:
                        continue
                    new_cost = (
                        ((new_a1 - target_area) / target_area) ** 2
                        + ((new_a2 - target_area) / target_area) ** 2
                    )
                    if new_cost + 1e-6 < cur_cost_g1 + cur_cost_g2:
                        # Confirm dissolved unions remain single valid Polygons without new holes.
                        p1 = _single_valid_polygon(
                            union_all([micro_polys[m] for m in (groups[g1] - {u})]),
                            max_holes=parent_holes,
                            min_area=min_block_area,
                        )
                        p2 = _single_valid_polygon(
                            union_all([micro_polys[m] for m in (groups[g2] | {u})]),
                            max_holes=parent_holes,
                            min_area=min_block_area,
                        )
                        if p1 is not None and p2 is not None:
                            groups[g1].remove(u)
                            groups[g2].add(u)
                            owner[u] = g2
                            group_areas[g1] = new_a1
                            group_areas[g2] = new_a2
                            group_fps[g1] -= cell_fps[u]
                            group_fps[g2] += cell_fps[u]
                            improved = True
                            break
            if not improved:
                break

        result_polys: list[Polygon] = []
        valid_all = True
        for g in range(k):
            dissolved = union_all([micro_polys[m] for m in groups[g]])
            poly = _single_valid_polygon(
                dissolved,
                max_holes=parent_holes,
                min_area=min_block_area,
            )
            if poly is None:
                valid_all = False
                break
            result_polys.append(poly)

        if valid_all:
            total_holes = sum(len(p.interiors) for p in result_polys)
            union_res = union_all(result_polys)
            uncov = float(polygon.symmetric_difference(union_res).area)
            if total_holes <= parent_holes and uncov <= max(0.01, polygon.area * 1e-6):
                return result_polys

    raise ValueError(
        f"Micro-mesh fallback could not partition component cleanly into {k} single contiguous Polygons"
    )


def _make_component_partition(
    boundary: Polygon | MultiPolygon,
    footprint_centroids: list[tuple[float, float, float]],
    *,
    target_blocks: int,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Partition each connected boundary component independently into contiguous Polygons."""
    components = sorted(
        [part for part in _polygon_parts(boundary) if part.area > 0],
        key=lambda p: (-float(p.area), _canonical_hash(p)),
    )
    if not components:
        raise ValueError("Boundary has no valid polygonal components to partition")

    areas = [float(comp.area) for comp in components]
    allocations = _allocate_blocks_proportional(areas, target_blocks)

    cells: list[dict[str, Any]] = []
    allocation_records: list[dict[str, Any]] = []

    for comp_idx, (comp, k_comp) in enumerate(zip(components, allocations)):
        # Scale minimum block area to 15% of the component's per-block target area,
        # floored only at a numerical sliver epsilon (1e-6 m^2). This accepts valid
        # sub-1 m^2 components when k_comp == 1 while still rejecting tiny slivers
        # during multi-block subdivision.
        min_block_area = max(1e-6, (float(comp.area) / k_comp) * 0.15)
        prepared_comp = prep(comp)
        comp_fps = [
            (fx, fy, farea)
            for (fx, fy, farea) in footprint_centroids
            if prepared_comp.covers(Point(fx, fy))
        ]
        bsp_result = _split_polygon_bsp(
            comp,
            k_comp,
            comp_fps,
            min_block_area=min_block_area,
        )
        if bsp_result is not None:
            comp_polys, comp_method = bsp_result
        else:
            comp_polys = _split_polygon_micromesh(
                comp,
                k_comp,
                comp_fps,
                min_block_area=min_block_area,
            )
            comp_method = "micromesh_fallback"

        if len(comp_polys) != k_comp:
            raise ValueError(
                f"Component {comp_idx} produced {len(comp_polys)} blocks instead of allocated {k_comp}"
            )
        for p in comp_polys:
            if not isinstance(p, Polygon) or not p.is_valid or p.is_empty:
                raise ValueError(f"Component {comp_idx} produced an invalid or non-Polygon block")

        # Deterministic north-to-south, west-to-east ordering within component.
        comp_polys.sort(key=lambda p: (-float(p.centroid.y), float(p.centroid.x), _canonical_hash(p)))
        for local_idx, poly in enumerate(comp_polys):
            cells.append({
                "component_index": comp_idx,
                "component_block_index": local_idx,
                "block_id": f"DRH_{_canonical_hash(poly)[:12].upper()}",
                "geometry": poly,
            })

        allocation_records.append({
            "component_index": comp_idx,
            "component_area_m2": float(comp.area),
            "area_share": float(comp.area / sum(areas)),
            "allocated_blocks": k_comp,
            "subdivision_method": comp_method,
            "min_block_area_m2": float(min(p.area for p in comp_polys)),
            "max_block_area_m2": float(max(p.area for p in comp_polys)),
        })

    block_areas = np.asarray([cell["geometry"].area for cell in cells], dtype=float)
    mean_area = float(block_areas.mean())
    area_cv = float(block_areas.std() / mean_area) if mean_area else 0.0
    return cells, {
        "component_count": len(components),
        "component_allocations": allocation_records,
        "target_blocks": target_blocks,
        "actual_blocks": len(cells),
        "area_uniformity_cv": area_cv,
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
    partition_method: str = "boundary_clipped_grid",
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
    partition_method:
        "boundary_clipped_grid" (legacy default) or "component_equal_area".
    """
    if partition_method not in PARTITION_METHODS:
        raise ValueError(
            f"partition_method must be one of {', '.join(PARTITION_METHODS)}"
        )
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

    total_study_footprint_area_m2 = (
        float(union_all([geom for _, geom in source_records]).area)
        if source_records
        else 0.0
    )

    if partition_method == "component_equal_area":
        footprint_centroids = [
            (float(geom.centroid.x), float(geom.centroid.y), float(geom.area))
            for _, geom in source_records
        ]
        cells, partition_info = _make_component_partition(
            boundary,
            footprint_centroids,
            target_blocks=target_blocks,
        )
        grid_selection = None
    else:
        cells, grid_selection = _make_partition(
            boundary,
            target_blocks=target_blocks,
            min_blocks=min_blocks,
            max_blocks=max_blocks,
        )
        partition_info = None

    block_geometries = [cell["geometry"] for cell in cells]
    block_ids = [cell["block_id"] for cell in cells]
    block_frame = gpd.GeoDataFrame(
        {
            "block_id": block_ids,
            "land_status": ["unknown"] * len(cells),
        },
        geometry=block_geometries,
        crs=metric_crs,
    )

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
        record: dict[str, Any] = {
            "block_id": cell["block_id"],
            "land_status": "unknown",
            "partition_method": partition_method,
            "area_m2": area_m2,
            "building_count": len(assigned),
            "building_footprint_area_m2": footprint_area,
            "building_coverage_ratio": min(1.0, footprint_area / area_m2) if area_m2 else 0.0,
            "geometry": block.geometry,
        }
        if partition_method == "component_equal_area":
            record["component_index"] = int(cell["component_index"])
            record["component_block_index"] = int(cell["component_block_index"])
        else:
            record["grid_row"] = int(cell["grid_row"])
            record["grid_column"] = int(cell["grid_column"])
        block_records.append(record)

    output_metric = gpd.GeoDataFrame(block_records, geometry="geometry", crs=metric_crs)
    disconnected_block_count = int(
        sum(1 for g in output_metric.geometry if len(_polygon_parts(g)) != 1)
    )
    if partition_method == "component_equal_area" and disconnected_block_count > 0:
        raise ValueError(
            f"component_equal_area produced {disconnected_block_count} disconnected or non-Polygon blocks"
        )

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

    assigned_within_block_footprint_area_m2 = float(
        output_metric["building_footprint_area_m2"].sum()
    )
    cross_block_clipped_footprint_area_m2 = (
        total_study_footprint_area_m2 - assigned_within_block_footprint_area_m2
    )

    output = output_metric.to_crs(OUTPUT_CRS)
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output.to_file(output_path, driver="GeoJSON")

    boundary_hash = _canonical_hash(boundary)
    manifest: dict[str, Any] = {
        "schema_version": "1.0",
        "study_area_id": f"STUDY_{boundary_hash[:12].upper()}",
        "output_file": output_path.name,
        "geometry_crs": OUTPUT_CRS,
        "metric_crs": metric_crs,
        "partition_method": partition_method,
        "partition_note": (
            "Component-first equal-area contiguous polygons clipped to each study boundary component; "
            "not official cadastral parcels or statutory redevelopment blocks."
            if partition_method == "component_equal_area"
            else "Computational grid cells clipped to the selected study boundary; "
            "not official cadastral parcels or statutory redevelopment blocks."
        ),
        "land_status_default": "unknown",
        "land_status_note": (
            "No land parcel is deemed legally available or approved from geospatial "
            "appearance. Scenario approval must be an explicit external assumption."
        ),
        "block_count": len(output),
        "disconnected_block_count": disconnected_block_count,
        "building_footprint_feature_count": len(source_records),
        "assigned_building_footprint_feature_count": len(source_records) - unassigned_footprints,
        "unassigned_building_footprint_feature_count": unassigned_footprints,
        "total_study_footprint_area_m2": total_study_footprint_area_m2,
        "assigned_within_block_footprint_area_m2": assigned_within_block_footprint_area_m2,
        "cross_block_clipped_footprint_area_m2": cross_block_clipped_footprint_area_m2,
        "building_count_semantics": (
            "Distinct source building-footprint features assigned once; not household or resident counts."
        ),
        "study_area_area_m2": float(boundary.area),
        "uncovered_area_m2": uncovered_area,
        "overlap_excess_area_m2": overlap_excess,
        "retrieved_at": datetime.now(timezone.utc).isoformat(),
        "limitations": [
            "Generated blocks are computational partitions, not official land parcels",
            "Building footprint detections are not household counts or occupancy records",
            "All parcels remain land_status=unknown until separately assessed",
            "No household eligibility, tenure, legal approval, structural safety, or land ownership is inferred",
        ],
    }
    if partition_info is not None:
        manifest["component_count"] = partition_info["component_count"]
        manifest["component_allocations"] = partition_info["component_allocations"]
        manifest["area_uniformity_cv"] = partition_info["area_uniformity_cv"]
    if grid_selection is not None:
        manifest["grid_selection"] = grid_selection

    manifest_path = output_path.with_suffix(".manifest.json")
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest
