import geopandas as gpd
import pytest
from shapely.geometry import LineString, MultiPolygon, Polygon, box
from shapely.ops import unary_union

from backend.app.geospatial.roads import (
    build_overpass_road_query,
    build_overpass_road_union_query,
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


def test_builds_union_query_for_multiple_polygon_bboxes():
    bboxes = [
        (72.800, 19.000, 72.802, 19.002),
        (72.804, 19.004, 72.806, 19.006),
        (72.808, 19.008, 72.810, 19.010),
    ]
    query = build_overpass_road_union_query(bboxes, timeout_seconds=45)
    assert query.startswith("[out:json][timeout:45];\n(\n")
    assert query.endswith("\n);\nout geom;")
    assert query.count('way["highway"]') == 3
    assert "  way[\"highway\"](19.0000000,72.8000000,19.0020000,72.8020000);" in query
    assert "  way[\"highway\"](19.0040000,72.8040000,19.0060000,72.8060000);" in query
    assert "  way[\"highway\"](19.0080000,72.8080000,19.0100000,72.8100000);" in query

    with pytest.raises(ValueError, match="At least one bbox"):
        build_overpass_road_union_query([])
    with pytest.raises(ValueError, match="bbox"):
        build_overpass_road_union_query([(72.80, 19.00, 72.81, 19.01), (73.0, 19.0, 72.0, 20.0)])


def test_download_osm_roads_uses_component_bboxes_deduplicates_and_clips_exact_multipolygon(tmp_path):
    # Third polygon is a triangle so its bbox upper-left corner lies outside the exact polygon.
    poly1 = box(72.800, 19.000, 72.802, 19.002)
    poly2 = box(72.804, 19.004, 72.806, 19.006)
    poly3 = Polygon([(72.808, 19.008), (72.810, 19.008), (72.810, 19.010)])
    multipolygon = MultiPolygon([poly1, poly2, poly3])

    boundary_path = tmp_path / "boundary.geojson"
    gpd.GeoDataFrame(
        {"id": [1]},
        geometry=[multipolygon],
        crs="EPSG:4326",
    ).to_file(boundary_path, driver="GeoJSON")

    payload = {
        "elements": [
            {
                "type": "way",
                "id": 101,
                "geometry": [
                    {"lon": 72.799, "lat": 19.001},
                    {"lon": 72.803, "lat": 19.001},
                ],
                "tags": {"highway": "residential", "name": "Cross Boundary Way"},
            },
            # Duplicate way returned from overlapping query region
            {
                "type": "way",
                "id": 101,
                "geometry": [
                    {"lon": 72.799, "lat": 19.001},
                    {"lon": 72.803, "lat": 19.001},
                ],
                "tags": {"highway": "residential", "name": "Cross Boundary Way"},
            },
            # Inside poly3's bbox corner, but completely outside poly3's actual triangle
            {
                "type": "way",
                "id": 202,
                "geometry": [
                    {"lon": 72.8082, "lat": 19.0095},
                    {"lon": 72.8088, "lat": 19.0098},
                ],
                "tags": {"highway": "service"},
            },
            # Short footway inside poly3's triangle must be retained
            {
                "type": "way",
                "id": 303,
                "geometry": [
                    {"lon": 72.8092, "lat": 19.0082},
                    {"lon": 72.8098, "lat": 19.0085},
                ],
                "tags": {"highway": "footway"},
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

    sent_query = session.calls[0][1]["data"]["data"]
    assert sent_query.count('way["highway"]') == 3
    assert "out geom;" in sent_query
    assert "(19.0000000,72.8000000,19.0020000,72.8020000)" in sent_query
    assert "(19.0040000,72.8040000,19.0060000,72.8060000)" in sent_query
    assert "(19.0080000,72.8080000,19.0100000,72.8100000)" in sent_query

    roads = gpd.read_file(output_path)
    assert list(roads["osm_way_id"]) == ["101", "303"]
    assert set(roads["highway"]) == {"residential", "footway"}
    boundary_union = unary_union([poly1, poly2, poly3])
    assert roads.geometry.within(boundary_union.buffer(1e-12)).all()
    assert len(manifest["query_component_bboxes_epsg4326"]) == 3
    assert manifest["feature_count"] == 2
