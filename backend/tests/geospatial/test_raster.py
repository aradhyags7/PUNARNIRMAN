from pathlib import Path
import warnings
from PIL import Image

import geopandas as gpd
import numpy as np
import pytest
import rasterio
from rasterio.transform import from_origin
from shapely.geometry import box

from backend.app.geospatial.raster import (
    _asset,
    _raster_scale_offset,
    _stretch_uint8,
    download_sentinel2_rgb,
)


def test_asset_resolves_common_names():
    assert _asset({"red": {"href": "red.tif"}}, ("red", "B04"))["href"] == "red.tif"
    assert _asset({"B04": {"href": "red.tif"}}, ("red", "B04"))["href"] == "red.tif"
    assert _asset({}, ("red", "B04")) is None


def test_reads_scale_and_offset_from_stac_raster_bands():
    assert _raster_scale_offset({"raster:bands": [{"scale": 0.0001, "offset": -0.1}]}) == (0.0001, -0.1)
    assert _raster_scale_offset({}) == (1.0, 0.0)


def test_stretch_maps_valid_percentile_range_to_uint8():
    values = np.array([[0.0, 10.0], [20.0, 30.0]], dtype=np.float32)
    valid = np.ones(values.shape, dtype=bool)
    result = _stretch_uint8(values, valid, (0, 100))
    assert result.dtype == np.uint8
    assert result[0, 0] == 0
    assert result[1, 1] == 255


def test_stretch_rejects_invalid_percentiles():
    with pytest.raises(ValueError, match="percentiles"):
        _stretch_uint8(np.ones((2, 2)), np.ones((2, 2), dtype=bool), (98, 2))


def test_stretch_rejects_empty_valid_mask():
    with pytest.raises(ValueError, match="no valid pixels"):
        _stretch_uint8(np.ones((2, 2)), np.zeros((2, 2), dtype=bool))


def test_stretch_zeros_nan_pixels_without_cast_warning():
    values = np.array(
        [[0.0, np.nan, 10.0], [20.0, 30.0, np.nan]],
        dtype=np.float32,
    )
    valid_mask = np.isfinite(values)
    with warnings.catch_warnings():
        warnings.simplefilter("error", RuntimeWarning)
        result = _stretch_uint8(values, valid_mask, (0, 100))

    assert result.dtype == np.uint8
    assert result.shape == values.shape
    assert result[0, 1] == 0
    assert result[1, 2] == 0
    assert result[0, 0] == 0
    assert result[0, 2] == 85
    assert result[1, 0] == 170
    assert result[1, 1] == 255


def _write_test_raster(path: Path, array: np.ndarray, transform) -> None:
    with rasterio.open(
        path,
        "w",
        driver="GTiff",
        height=array.shape[0],
        width=array.shape[1],
        count=1,
        dtype=array.dtype,
        crs="EPSG:4326",
        transform=transform,
        nodata=0,
    ) as dataset:
        dataset.write(array, 1)


@pytest.mark.parametrize("context_buffer_m", [0, 20])
def test_download_rgb_clips_renders_and_reports_aoi_cloud_fraction(tmp_path: Path, context_buffer_m):
    transform = from_origin(72.8, 19.02, 0.0001, 0.0001)
    base = np.arange(1, 50, dtype=np.uint16).reshape(7, 7) * 100
    base[0, 0] = 0
    raster_paths = {}
    for band, multiplier in (("red", 1), ("green", 2), ("blue", 3)):
        path = tmp_path / f"{band}.tif"
        _write_test_raster(path, (base * multiplier).astype(np.uint16), transform)
        raster_paths[band] = str(path)

    scl = np.full((7, 7), 4, dtype=np.uint8)
    scl[2, 2] = 9
    scl_path = tmp_path / "scl.tif"
    _write_test_raster(scl_path, scl, transform)
    raster_paths["scl"] = str(scl_path)

    boundary_path = tmp_path / "boundary.geojson"
    gpd.GeoDataFrame(
        {"id": [1]},
        geometry=[box(72.8001, 19.0194, 72.8006, 19.0199)],
        crs="EPSG:4326",
    ).to_file(boundary_path, driver="GeoJSON")

    scene = {
        "scene_id": "TEST_SCENE",
        "collection_id": "sentinel-2-l2a",
        "acquisition_datetime": "2026-01-15T00:00:00+00:00",
        "scene_cloud_cover_percent": 8.0,
        "assets": {
            band: {
                "href": path,
                "raster:bands": [{"scale": 0.0001, "offset": -0.1}] if band != "scl" else [],
            }
            for band, path in raster_paths.items()
        },
    }
    output_path = tmp_path / "satellite_rgb.png"
    metadata = download_sentinel2_rgb(scene, boundary_path, output_path, context_buffer_m=context_buffer_m)

    assert output_path.is_file()
    assert output_path.with_suffix(".metadata.json").is_file()
    assert metadata["scene_id"] == "TEST_SCENE"
    assert metadata["aoi_cloud_fraction"] == pytest.approx(1 / 25)
    assert metadata["context_buffer_m"] == context_buffer_m
    with Image.open(output_path) as raster:
        assert raster.mode == "RGBA"
        if context_buffer_m:
            assert raster.getchannel("A").getextrema() == (0, 255)
    assert len(metadata["coordinates"]) == 4
    assert metadata["target_crs"] == "EPSG:4326"
    assert metadata["width"] <= 4096
    assert metadata["height"] <= 4096


def test_rgb_export_requires_longitude_latitude_output(tmp_path: Path):
    with pytest.raises(ValueError, match="EPSG:4326"):
        download_sentinel2_rgb(
            {"assets": {}},
            tmp_path / "boundary.geojson",
            tmp_path / "rgb.png",
            target_crs="EPSG:32643",
        )
