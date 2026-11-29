from pathlib import Path

import geopandas as gpd

from backend.app.geospatial.geometry import prepare_study_area


REPOSITORY_ROOT = Path(__file__).resolve().parents[3]
SOURCE_BOUNDARY = REPOSITORY_ROOT / "data/raw/dharavi_sra_2016_kumbhar_wada.geojson"


def test_historical_kumbhar_wada_source_contains_expected_cluster_features():
    frame = gpd.read_file(SOURCE_BOUNDARY)
    assert len(frame) == 3
    assert set(frame["cluster_id"]) == {"GN_074A", "GN_074B", "GN_074C"}
    assert set(frame["slum_name"]) == {"KUMBHAR WADA"}
    assert set(frame["competent_authority_label"]) == {"DHARAVI"}
    assert frame.crs.to_epsg() == 4326
    assert frame.geometry.is_valid.all()
    assert frame.geometry.area.sum() > 0


def test_historical_kumbhar_wada_features_prepare_as_valid_study_area(tmp_path):
    manifest = prepare_study_area(SOURCE_BOUNDARY, tmp_path / "processed")
    prepared = gpd.read_file(tmp_path / "processed" / "boundary.geojson")

    assert len(prepared) == 1
    assert prepared.crs.to_epsg() == 4326
    assert prepared.geometry.iloc[0].is_valid
    assert manifest.area_m2 > 100_000
    assert manifest.area_m2 < 160_000
    assert manifest.provenance_status == "sidecar_present_unvalidated"
    assert manifest.study_area_id.startswith("STUDY_")
