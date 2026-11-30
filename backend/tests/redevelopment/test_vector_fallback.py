import json

import geopandas as gpd
import pyogrio
from shapely.geometry import MultiPolygon, box, mapping, shape

from app.redevelopment import geography, vector_tiles


def test_study_uses_georeferenced_vector_tiles_and_reuses_the_completed_extract(tmp_path, monkeypatch):
    boundary = box(72.8393, 19.0354, 72.8422, 19.03775)
    buildings = MultiPolygon([box(72.8402, 19.0362, 72.8404, 19.0364), box(72.8417, 19.0372, 72.8419, 19.0374)])
    archive = tmp_path / "test-tiles"
    pyogrio.write_dataframe(
        gpd.GeoDataFrame({"render_height": [12.0], "render_min_height": [2.0]}, geometry=[buildings], crs="EPSG:4326"),
        archive,
        layer="building",
        driver="MVT",
        dataset_options={"MINZOOM": "14", "MAXZOOM": "14"},
    )
    template = vector_tiles.INDEX + "/sample_2026/{z}/{x}/{y}.pbf"
    requests = []

    def unavailable(*_):
        raise ValueError("Overpass unavailable")

    def download(url, _limit, _user_agent):
        requests.append(url)
        if url == vector_tiles.INDEX:
            return json.dumps({"tiles": [template]}).encode()
        tile = archive / url.split("sample_2026/", 1)[1]
        return tile.read_bytes() if tile.is_file() else b""

    monkeypatch.setattr(geography, "_osm", unavailable)
    def unavailable_imagery(*_):
        raise AssertionError("Fallback must not wait for live satellite requests")

    monkeypatch.setattr(geography, "_satellite", unavailable_imagery)
    monkeypatch.setattr(vector_tiles, "_download", download)

    stages = []
    result = geography.analyze(mapping(boundary), 3, tmp_path / "state", stages.append)
    footprints = result["layers"]["study_buildings"]["features"]
    assert len({row["id"] for row in footprints}) == 2
    assert all(boundary.covers(shape(row["geometry"])) for row in footprints)
    assert all(row["properties"]["height_m"] == 12.0 for row in footprints)
    assert all(row["properties"]["min_height_m"] == 2.0 for row in footprints)
    assert len(result["blocks"]["features"]) == 3
    assert sum(bool(row["properties"]["building_ids"]) for row in result["blocks"]["features"]) == 2
    assert result["provenance"]["records"][0]["snapshot"] == "sample_2026"
    assert result["satellite"] is None
    assert "Overpass unavailable · loading OpenFreeMap vector data" in stages
    assert len(requests) >= 2

    requests.clear()
    stages.clear()
    assert geography.analyze(mapping(boundary), 3, tmp_path / "state", stages.append) == result
    assert requests == []
    assert "Loading cached OpenFreeMap vector data" in stages
