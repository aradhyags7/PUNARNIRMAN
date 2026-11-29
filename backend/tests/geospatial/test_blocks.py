from pathlib import Path
import subprocess
import sys

import geopandas as gpd
import numpy as np
import pytest
from shapely import affinity, union_all
from shapely.geometry import MultiPolygon, Polygon, box

from backend.app.geospatial.blocks import (
    _allocate_blocks_proportional,
    _make_component_partition,
    _single_valid_polygon,
    _split_polygon_bsp,
    _split_polygon_micromesh,
    generate_redevelopment_blocks,
)


def test_generates_15_non_overlapping_blocks_and_assigns_footprints_once(tmp_path: Path):
    boundary_path = tmp_path / "boundary.geojson"
    buildings_path = tmp_path / "buildings.geojson"
    output_path = tmp_path / "blocks.geojson"

    boundary = box(72.80, 19.00, 72.81, 19.01)
    gpd.GeoDataFrame({"id": ["pilot"]}, geometry=[boundary], crs="EPSG:4326").to_file(
        boundary_path, driver="GeoJSON"
    )
    buildings = gpd.GeoDataFrame(
        {
            "building_id": ["B1", "B2", "B3"],
            "confidence": [0.95, 0.91, 0.99],
        },
        geometry=[
            box(72.801, 19.001, 72.8015, 19.0015),
            box(72.805, 19.005, 72.8055, 19.0055),
            box(72.809, 19.009, 72.8095, 19.0095),
        ],
        crs="EPSG:4326",
    )
    buildings.to_file(buildings_path, driver="GeoJSON")

    manifest = generate_redevelopment_blocks(
        boundary_path,
        buildings_path,
        output_path,
        target_blocks=15,
    )

    blocks = gpd.read_file(output_path)
    assert len(blocks) == 15
    assert blocks["block_id"].is_unique
    assert blocks["land_status"].eq("unknown").all()
    assert blocks["partition_method"].eq("boundary_clipped_grid").all()
    assert blocks["building_count"].sum() == 3
    assert blocks["building_footprint_area_m2"].sum() > 0
    assert blocks.crs.to_epsg() == 4326
    assert blocks.geometry.is_valid.all()
    assert manifest["block_count"] == 15
    assert manifest["uncovered_area_m2"] < 0.01
    assert manifest["overlap_excess_area_m2"] < 0.01
    assert manifest["building_count_semantics"].startswith("Distinct source")


def test_building_count_is_not_inferred_from_area(tmp_path: Path):
    boundary_path = tmp_path / "boundary.geojson"
    buildings_path = tmp_path / "buildings.geojson"
    gpd.GeoDataFrame(
        {"id": [1]},
        geometry=[box(72.80, 19.00, 72.81, 19.01)],
        crs="EPSG:4326",
    ).to_file(boundary_path, driver="GeoJSON")
    gpd.GeoDataFrame(
        {"building_id": ["one_record"]},
        geometry=[box(72.804, 19.004, 72.806, 19.006)],
        crs="EPSG:4326",
    ).to_file(buildings_path, driver="GeoJSON")

    result = generate_redevelopment_blocks(
        boundary_path,
        buildings_path,
        tmp_path / "blocks.geojson",
        target_blocks=10,
        min_blocks=10,
        max_blocks=25,
    )
    assert result["building_footprint_feature_count"] == 1
    assert result["building_count_semantics"].find("not household") >= 0


def test_rejects_block_count_outside_frozen_scope(tmp_path: Path):
    with pytest.raises(ValueError, match="at least 10"):
        generate_redevelopment_blocks(
            tmp_path / "missing.geojson",
            tmp_path / "missing-buildings.geojson",
            tmp_path / "out.geojson",
            target_blocks=5,
            min_blocks=5,
            max_blocks=10,
        )


def test_proportional_allocation_kumbhar_wada_proportions_and_minimum_one():
    areas = [66090.26, 40230.34, 35116.65]
    assert _allocate_blocks_proportional(areas, 10) == [5, 3, 2]
    assert _allocate_blocks_proportional(areas, 14) == [7, 4, 3]
    assert _allocate_blocks_proportional(areas, 15) == [7, 4, 4]
    assert _allocate_blocks_proportional(areas, 25) == [12, 7, 6]

    # Tiny third component must still receive at least 1 block.
    skewed = [100000.0, 50000.0, 10.0]
    alloc = _allocate_blocks_proportional(skewed, 10)
    assert sum(alloc) == 10
    assert min(alloc) >= 1
    assert alloc == _allocate_blocks_proportional(skewed, 10)

    with pytest.raises(ValueError, match="cannot be smaller"):
        _allocate_blocks_proportional(areas, 2)


def test_convex_and_elongated_polygon_splitting():
    convex = box(0, 0, 200, 200)
    res_convex = _split_polygon_bsp(convex, 4, [], min_block_area=100.0)
    assert res_convex is not None
    polys_convex, _ = res_convex
    assert len(polys_convex) == 4
    assert all(p.geom_type == "Polygon" and p.is_valid for p in polys_convex)
    assert all(abs(p.area - 10000.0) < 1.0 for p in polys_convex)

    # Diagonal 8:1 elongated strip rotated 45 degrees.
    strip = affinity.rotate(box(0, 0, 800, 100), 45, origin=(0, 0))
    res_strip = _split_polygon_bsp(strip, 4, [], min_block_area=100.0)
    assert res_strip is not None
    polys_strip, _ = res_strip
    assert len(polys_strip) == 4
    assert all(p.geom_type == "Polygon" and p.is_valid for p in polys_strip)
    assert all(abs(p.area - (strip.area / 4.0)) < 1.0 for p in polys_strip)


def test_strongly_concave_polygon_and_micromesh_fallback():
    # Deep U-shaped concave polygon.
    u_shape = Polygon([
        (0, 0), (300, 0), (300, 260), (220, 260),
        (220, 60), (80, 60), (80, 260), (0, 260),
    ])
    polys = _split_polygon_micromesh(u_shape, 4, [], min_block_area=100.0)
    assert len(polys) == 4
    assert all(p.geom_type == "Polygon" and p.is_valid and not p.is_empty for p in polys)
    union = union_all(polys)
    assert u_shape.symmetric_difference(union).area < 1.0
    assert abs(sum(p.area for p in polys) - union.area) < 1e-4


def test_single_valid_polygon_rejects_disconnected_invalid_and_empty():
    disconnected = MultiPolygon([box(0, 0, 10, 10), box(20, 20, 30, 30)])
    assert _single_valid_polygon(disconnected, max_holes=0, min_area=1.0) is None
    assert _single_valid_polygon(Polygon(), max_holes=0, min_area=1.0) is None
    # Bowtie self-intersecting polygon splits into 2 valid parts -> rejected as disconnected.
    bowtie = Polygon([(0, 0), (10, 10), (10, 0), (0, 10)])
    assert _single_valid_polygon(bowtie, max_holes=0, min_area=1.0) is None
    # Unintended hole rejected when max_holes=0.
    holed = box(0, 0, 100, 100).difference(box(30, 30, 70, 70))
    assert _single_valid_polygon(holed, max_holes=0, min_area=1.0) is None


def test_component_equal_area_integration_determinism_and_accounting(tmp_path: Path):
    # Three disconnected WGS84 components: convex, U-shaped concave, and diagonal elongated.
    comp_a = box(72.8000, 19.0000, 72.8020, 19.0020)
    comp_b = Polygon([
        (72.8030, 19.0030), (72.8050, 19.0030), (72.8050, 19.0046), (72.8044, 19.0046),
        (72.8044, 19.0035), (72.8036, 19.0035), (72.8036, 19.0046), (72.8030, 19.0046),
    ])
    comp_c = affinity.rotate(box(72.8060, 19.0055, 72.8095, 19.0061), 35, origin=(72.8060, 19.0055))
    boundary = MultiPolygon([comp_a, comp_b, comp_c])

    boundary_path = tmp_path / "boundary.geojson"
    gpd.GeoDataFrame({"id": ["pilot"]}, geometry=[boundary], crs="EPSG:4326").to_file(
        boundary_path, driver="GeoJSON"
    )

    # Overlapping and straddling building footprints across all 3 components.
    buildings_path = tmp_path / "buildings.geojson"
    gpd.GeoDataFrame(
        {"building_id": ["F1", "F2", "F3", "F4", "F5"]},
        geometry=[
            box(72.8008, 19.0008, 72.8012, 19.0012),  # spans middle of comp_a
            box(72.8010, 19.0009, 72.8014, 19.0013),  # overlaps F1
            box(72.8031, 19.0031, 72.8035, 19.0034),  # in comp_b left leg
            box(72.8045, 19.0031, 72.8049, 19.0034),  # in comp_b right leg
            box(72.8070, 19.0063, 72.8075, 19.0066),  # in comp_c
        ],
        crs="EPSG:4326",
    ).to_file(buildings_path, driver="GeoJSON")

    out1 = tmp_path / "blocks_1.geojson"
    out2 = tmp_path / "blocks_2.geojson"
    m1 = generate_redevelopment_blocks(
        boundary_path, buildings_path, out1, target_blocks=12, partition_method="component_equal_area",
    )
    m2 = generate_redevelopment_blocks(
        boundary_path, buildings_path, out2, target_blocks=12, partition_method="component_equal_area",
    )

    gdf1 = gpd.read_file(out1)
    gdf2 = gpd.read_file(out2)

    assert len(gdf1) == 12
    assert list(gdf1["block_id"]) == list(gdf2["block_id"])
    assert gdf1["block_id"].is_unique
    assert (gdf1.geometry.geom_type == "Polygon").all()
    assert gdf1.geometry.is_valid.all()
    assert not gdf1.geometry.is_empty.any()
    assert (gdf1["land_status"] == "unknown").all()
    assert (gdf1["partition_method"] == "component_equal_area").all()
    assert ((gdf1["building_coverage_ratio"] >= 0.0) & (gdf1["building_coverage_ratio"] <= 1.0)).all()
    assert gdf1["building_count"].sum() == 5

    # Verify every block lies inside exactly one component.
    comps_m = list(gpd.GeoSeries([comp_a, comp_b, comp_c], crs="EPSG:4326").to_crs("EPSG:32643"))
    blocks_m = gdf1.to_crs("EPSG:32643")
    for geom in blocks_m.geometry:
        containing = [i for i, cm in enumerate(comps_m) if geom.intersection(cm).area > 1.0]
        assert len(containing) == 1

    assert m1["component_count"] == 3
    assert m1["disconnected_block_count"] == 0
    assert m1["uncovered_area_m2"] < 0.01
    assert m1["overlap_excess_area_m2"] < 0.01
    assert m1["assigned_building_footprint_feature_count"] == 5
    assert m1["unassigned_building_footprint_feature_count"] == 0
    assert m1["total_study_footprint_area_m2"] >= m1["assigned_within_block_footprint_area_m2"] - 1e-6
    assert m1["cross_block_clipped_footprint_area_m2"] >= -1e-6


def test_cli_exposes_partition_method_option():
    repo_root = Path(__file__).resolve().parents[3]
    result = subprocess.run(
        [sys.executable, "scripts/prepare_dharavi.py", "generate-blocks", "--help"],
        cwd=repo_root,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0
    assert "--partition-method" in result.stdout
    assert "component_equal_area" in result.stdout


def test_micromesh_refinement_inspects_cells_beyond_u0():
    # On both concave shapes, u=0 is not transferable; without full-sweep refinement,
    # area CV stays > 0.07 (u_shape) and > 0.13 (s_curve). Full refinement drops CV < 0.02.
    u_shape = Polygon([
        (0, 0), (300, 0), (300, 260), (220, 260),
        (220, 60), (80, 60), (80, 260), (0, 260),
    ])
    u_polys = _split_polygon_micromesh(u_shape, 4, [], min_block_area=100.0)
    u_areas = np.array([p.area for p in u_polys], dtype=float)
    assert len(u_polys) == 4
    assert all(p.geom_type == "Polygon" and p.is_valid for p in u_polys)
    assert float(u_areas.std() / u_areas.mean()) < 0.01

    s_curve = Polygon([
        (0, 0), (300, 0), (300, 180), (100, 180), (100, 220), (300, 220),
        (300, 300), (0, 300), (0, 120), (200, 120), (200, 80), (0, 80),
    ])
    s_polys = _split_polygon_micromesh(s_curve, 5, [], min_block_area=100.0)
    s_areas = np.array([p.area for p in s_polys], dtype=float)
    assert len(s_polys) == 5
    assert all(p.geom_type == "Polygon" and p.is_valid for p in s_polys)
    assert float(s_areas.std() / s_areas.mean()) < 0.02


def test_sub_1m2_component_k1_accepted_and_relative_multi_block_threshold(tmp_path: Path):
    tiny = box(0, 0, 0.5, 1.0)
    cells, info = _make_component_partition(tiny, [], target_blocks=1)
    assert len(cells) == 1
    assert info["actual_blocks"] == 1
    assert cells[0]["geometry"].geom_type == "Polygon"
    assert abs(cells[0]["geometry"].area - 0.5) < 1e-9

    # Multi-block split of sub-1 m^2 polygon satisfies relative min_block_area.
    rel_min = max(1e-6, (0.5 / 4.0) * 0.15)
    bsp_res = _split_polygon_bsp(tiny, 4, [], min_block_area=rel_min)
    assert bsp_res is not None
    assert len(bsp_res[0]) == 4
    assert all(p.area >= rel_min for p in bsp_res[0])

    # Tighter min_block_area (> 0.125) rejects invalid split children rather than emitting slivers.
    assert _split_polygon_bsp(tiny, 4, [], min_block_area=0.2) is None
    with pytest.raises(ValueError, match="Micro-mesh fallback"):
        _split_polygon_micromesh(tiny, 4, [], min_block_area=0.2)

    # End-to-end MultiPolygon with a ~0.5 m^2 component (in EPSG:32643) plus two large ones.
    large_a = box(72.8000, 19.0000, 72.8015, 19.0015)
    large_b = box(72.8030, 19.0030, 72.8045, 19.0045)
    tiny_wgs84 = gpd.GeoSeries([box(273000.0, 2102000.0, 273000.5, 2102001.0)], crs="EPSG:32643").to_crs("EPSG:4326").iloc[0]
    boundary_path = tmp_path / "boundary.geojson"
    gpd.GeoDataFrame(
        {"id": ["b"]},
        geometry=[MultiPolygon([large_a, large_b, tiny_wgs84])],
        crs="EPSG:4326",
    ).to_file(boundary_path, driver="GeoJSON")
    buildings_path = tmp_path / "buildings.geojson"
    gpd.GeoDataFrame(
        {"building_id": ["B1"]},
        geometry=[box(72.8005, 19.0005, 72.8007, 19.0007)],
        crs="EPSG:4326",
    ).to_file(buildings_path, driver="GeoJSON")

    manifest = generate_redevelopment_blocks(
        boundary_path,
        buildings_path,
        tmp_path / "blocks.geojson",
        target_blocks=10,
        partition_method="component_equal_area",
    )
    assert manifest["block_count"] == 10
    assert manifest["disconnected_block_count"] == 0
    assert min(rec["component_area_m2"] for rec in manifest["component_allocations"]) < 1.0


def test_bsp_footprint_filtering_excludes_centroids_outside_concave_polygon():
    # Concave U-shape whose bounding box includes the empty inner bay (100..200, 80..200).
    u_poly = Polygon([
        (0, 0), (300, 0), (300, 200), (200, 200),
        (200, 80), (100, 80), (100, 200), (0, 200),
    ])
    inside_only = [
        (0.0, 100.0, 50.0),   # lies directly on exterior boundary
        (50.0, 150.0, 50.0),  # inside left arm
        (250.0, 150.0, 50.0), # inside right arm
    ]
    with_outside_bay = inside_only + [
        (150.0, 150.0, 1e9),  # inside u_poly.bounds, strictly outside u_poly!
    ]

    res_clean = _split_polygon_bsp(u_poly, 2, inside_only, min_block_area=100.0)
    res_with_bay = _split_polygon_bsp(u_poly, 2, with_outside_bay, min_block_area=100.0)
    assert res_clean is not None and res_with_bay is not None
    assert all(p1.equals(p2) for p1, p2 in zip(res_clean[0], res_with_bay[0]))


def test_holed_and_very_narrow_polygon_splitting():
    holed = box(0, 0, 200, 200).difference(box(70, 70, 130, 130))
    res_holed = _split_polygon_bsp(holed, 4, [], min_block_area=100.0)
    assert res_holed is not None
    assert len(res_holed[0]) == 4
    assert all(p.geom_type == "Polygon" and p.is_valid for p in res_holed[0])

    narrow = box(0, 0, 1000, 10)
    res_narrow = _split_polygon_bsp(narrow, 5, [], min_block_area=10.0)
    assert res_narrow is not None
    assert len(res_narrow[0]) == 5
    assert all(abs(p.area - 2000.0) < 1.0 for p in res_narrow[0])
