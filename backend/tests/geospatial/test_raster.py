import numpy as np
import pytest

from backend.app.geospatial.raster import _asset, _raster_scale_offset, _stretch_uint8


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
