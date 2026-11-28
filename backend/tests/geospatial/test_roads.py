import geopandas as gpd
import pytest
from shapely.geometry import LineString, box

from backend.app.geospatial.roads import (
    build_overpass_road_query,
    download_osm_roads,
)


def test_builds_bounded_overpass_query():
    query = build_overpass_road_query((72.8, 19.0, 72.81, 19.01))
    assert '[out:json][timeout:60]' in query
    assert 'way["highway"]' in query
    assert '(19.0000000,72.8000000,19.0100000,72.8100000)' in query


def test_rejects_invalid_bbox_and_timeout():
    with pytest.raises(ValueError, match="bbox"):
        build_overpass_road_query((73.0, 19.0, 72.0, 20.0))
    with pytest.raises(ValueError, match="timeout"):
        build_overpass_road_query((72.8, 19.0, 72.81, 19.01), timeout_seconds=200)


class FakeResponse:
    def __init__(self, payload):
        self._payload = payload

    def raise_for_status(self):
        return None

    def json(self):
        return self._payload


class FakeSession:
    def __init__(self, payload):
        self.headers = {}
        self.payload = payload
        self.calls = []

    def post(self, url, **kwargs):
        self.calls.append((url, kwargs))
        return FakeResponse(self.payload)


def test_download_osm_roads_clips_features_and_writes_provenance(tmp_path):
    boundary_path = tmp_path / "boundary.geojson"
    gpd.GeoDataFrame(
        {"id": [1]},
        geometry=[box(72.80, 19.00, 72.81, 19.01)],
        crs="EPSG:4326",
    ).to_file(boundary_path, driver="GeoJSON")

    payload = {
        "elements": [
            {
                "type": "way",
                "id": 123,
                "geometry": [
                    {"lon": 72.795, "lat": 19.005},
                    {"lon": 72.805, "lat": 19.005},
                ],
                "tags": {"highway": "residential", "name": "Test Road"},
            },
            {
                "type": "way",
                "id": 456,
                "geometry": [
                    {"lon": 73.0, "lat": 19.0},
                    {"lon": 73.01, "lat": 19.01},
                ],
                "tags": {"highway": "service"},
            },
        ]
    }
    session = FakeSession(payload)
    output_path = tmp_path / "roads.geojson"

    manifest = download_osm_roads(
        boundary_path,
        output_path,
        request_session=session,
    )

    roads = gpd.read_file(output_path)
    assert len(roads) == 1
    assert roads.iloc[0]["osm_way_id"] == "123"
    assert roads.iloc[0]["name"] == "Test Road"
    assert roads.geometry.iloc[0].within(box(72.8, 19.0, 72.81, 19.01))
    assert manifest["feature_count"] == 1
    assert manifest["license"] == "Open Database License (ODbL) 1.0"
    assert output_path.with_suffix(".provenance.json").is_file()
    assert len(session.calls) == 1
