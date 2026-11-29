import csv
import gzip
import io
import json
from pathlib import Path

import geopandas as gpd
from shapely.geometry import box

from backend.app.geospatial.footprints import (
    SCORE_THRESHOLDS_URL,
    download_google_open_buildings,
)


class FakeResponse:
    def __init__(self, *, text=None, binary=None):
        self.text = text
        self.binary = binary
        self.headers = {"Content-Length": str(len(binary))} if binary is not None else {}

    def raise_for_status(self):
        return None

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False

    def iter_content(self, chunk_size):
        for start in range(0, len(self.binary), chunk_size):
            yield self.binary[start:start + chunk_size]


class FakeSession:
    def __init__(self, score_csv, shard_bytes):
        self.headers = {}
        self.score_csv = score_csv
        self.shard_bytes = shard_bytes
        self.urls = []

    def get(self, url, **kwargs):
        self.urls.append(url)
        if url == SCORE_THRESHOLDS_URL:
            return FakeResponse(text=self.score_csv)
        return FakeResponse(binary=self.shard_bytes)


def make_shard_csv():
    fields = ["latitude", "longitude", "area_in_meters", "confidence", "geometry", "full_plus_code"]
    rows = [
        {
            "latitude": "19.005",
            "longitude": "72.805",
            "area_in_meters": "100",
            "confidence": "0.95",
            "geometry": box(72.804, 19.004, 72.806, 19.006).wkt,
            "full_plus_code": "7JQ2TEST+AA",
        },
        {
            "latitude": "19.05",
            "longitude": "72.95",
            "area_in_meters": "100",
            "confidence": "0.99",
            "geometry": box(72.95, 19.05, 72.951, 19.051).wkt,
            "full_plus_code": "7JQ2OUT+AA",
        },
        {
            "latitude": "19.006",
            "longitude": "72.806",
            "area_in_meters": "80",
            "confidence": "0.70",
            "geometry": box(72.805, 19.005, 72.807, 19.007).wkt,
            "full_plus_code": "7JQ2LOW+AA",
        },
    ]
    text_stream = io.StringIO()
    writer = csv.DictWriter(text_stream, fieldnames=fields)
    writer.writeheader()
    writer.writerows(rows)
    compressed = io.BytesIO()
    with gzip.GzipFile(fileobj=compressed, mode="wb") as gz:
        gz.write(text_stream.getvalue().encode("utf-8"))
    return compressed.getvalue()


def test_downloads_only_intersecting_shard_filters_and_clips_footprints(tmp_path: Path):
    boundary_path = tmp_path / "boundary.geojson"
    gpd.GeoDataFrame(
        {"id": [1]},
        geometry=[box(72.8, 19.0, 72.81, 19.01)],
        crs="EPSG:4326",
    ).to_file(boundary_path, driver="GeoJSON")

    score_fields = [
        "s2_token",
        "geometry",
        "confidence_threshold_80%_precision",
        "confidence_threshold_85%_precision",
        "confidence_threshold_90%_precision",
    ]
    score_stream = io.StringIO()
    writer = csv.DictWriter(score_stream, fieldnames=score_fields)
    writer.writeheader()
    writer.writerow({
        "s2_token": "abcd123",
        "geometry": box(72.7, 18.9, 73.0, 19.1).wkt,
        "confidence_threshold_80%_precision": "0.75",
        "confidence_threshold_85%_precision": "0.78",
        "confidence_threshold_90%_precision": "0.80",
    })
    writer.writerow({
        "s2_token": "outside",
        "geometry": box(73.5, 19.5, 74.0, 20.0).wkt,
        "confidence_threshold_90%_precision": "0.80",
    })

    session = FakeSession(score_stream.getvalue(), make_shard_csv())
    output_path = tmp_path / "processed" / "buildings.geojson"
    manifest = download_google_open_buildings(
        boundary_path,
        output_path,
        cache_dir=tmp_path / "cache",
        precision_target="90",
        max_total_download_mb=1,
        request_session=session,
    )

    result = gpd.read_file(output_path)
    assert len(result) == 1
    assert result.iloc[0]["confidence"] == 0.95
    assert result.iloc[0]["s2_token"] == "abcd123"
    assert result.crs.to_epsg() == 4326
    assert result.geometry.iloc[0].within(box(72.8, 19.0, 72.81, 19.01))
    assert manifest["license"] == "CC BY 4.0"
    assert manifest["feature_count"] == 1
    assert manifest["selected_s2_shards"][0]["confidence_threshold"] == 0.8
    assert manifest["selected_s2_shards"][0]["rows_scanned"] == 3
    assert len(session.urls) == 2  # threshold index plus one intersecting data shard
    assert output_path.with_suffix(".provenance.json").is_file()
    assert json.loads(output_path.with_suffix(".provenance.json").read_text())["feature_count"] == 1


def test_rejects_unknown_precision_target():
    import pytest

    with pytest.raises(ValueError, match="precision_target"):
        download_google_open_buildings(
            Path("not-read.geojson"),
            Path("out.geojson"),
            precision_target="95",
        )
