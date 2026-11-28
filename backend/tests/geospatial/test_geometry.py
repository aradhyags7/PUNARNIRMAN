from pathlib import Path

import geopandas as gpd
import pytest
from shapely.geometry import LineString, Polygon, box

from backend.app.geospatial.geometry import prepare_study_area


def test_prepare_study_area_dissolves_overlapping_polygons_and_writes_manifest(tmp_path: Path):
    source = tmp_path / "boundary.geojson"
    output = tmp_path / "processed"
    # Two overlapping source features; area must be computed on their union.
    gdf = gpd.GeoDataFrame(
        {"source_id": ["one", "two"]},
        geometry=[box(72.80, 19.00, 72.81, 19.01), box(72.805, 19.00, 72.815, 19.01)],
        crs="EPSG:4326",
    )
    gdf.to_file(source, driver="GeoJSON")

    manifest = prepare_study_area(source, output)

    prepared = gpd.read_file(output / "boundary.geojson")
    assert len(prepared) == 1
    assert prepared.crs.to_epsg() == 4326
    assert prepared.geometry.iloc[0].is_valid
    assert manifest.area_m2 > 0
    assert manifest.input_feature_count == 2
    assert manifest.geometry_type in {"Polygon", "MultiPolygon"}
    assert manifest.provenance_status == "metadata_required"
    assert (output / "study_area_manifest.json").is_file()


def test_repairs_invalid_polygon_before_export(tmp_path: Path):
    source = tmp_path / "invalid.geojson"
    bow_tie = Polygon([(72.80, 19.00), (72.81, 19.01), (72.80, 19.01), (72.81, 19.00), (72.80, 19.00)])
    gpd.GeoDataFrame({"id": [1]}, geometry=[bow_tie], crs="EPSG:4326").to_file(
        source, driver="GeoJSON"
    )

    manifest = prepare_study_area(source, tmp_path / "out")

    assert manifest.repaired_feature_count == 1
    assert gpd.read_file(tmp_path / "out" / "boundary.geojson").geometry.iloc[0].is_valid


def test_rejects_line_only_boundary(tmp_path: Path):
    source = tmp_path / "line.geojson"
    gpd.GeoDataFrame(
        {"id": [1]},
        geometry=[LineString([(72.80, 19.00), (72.81, 19.01)])],
        crs="EPSG:4326",
    ).to_file(source, driver="GeoJSON")

    with pytest.raises(ValueError, match="polygonal"):
        prepare_study_area(source, tmp_path / "out")


def test_rejects_missing_boundary_file(tmp_path: Path):
    with pytest.raises(FileNotFoundError):
        prepare_study_area(tmp_path / "missing.geojson", tmp_path / "out")
