from pathlib import Path

import geopandas as gpd
import pytest
from shapely.geometry import box

from backend.app.geospatial.blocks import generate_redevelopment_blocks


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
