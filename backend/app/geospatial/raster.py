"""Download, clip, and render Sentinel-2 L2A RGB COG assets.

The input is a scene record emitted by imagery.search_sentinel2_scenes.
The output is a bounded PNG with geographic corner coordinates and explicit
AOI-specific cloud assessment when an SCL asset is available.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import rasterio
from PIL import Image
from rasterio.features import geometry_mask
from rasterio.mask import mask
from rasterio.transform import array_bounds
from rasterio.warp import Resampling, calculate_default_transform, reproject
from shapely.geometry import box, mapping
from shapely.ops import unary_union


BAND_CANDIDATES = {
    "red": ("red", "B04", "b04"),
    "green": ("green", "B03", "b03"),
    "blue": ("blue", "B02", "b02"),
}
SCL_CANDIDATES = ("scl", "SCL", "scene_classification")


def _asset(assets: dict[str, Any], candidates: tuple[str, ...]) -> dict[str, Any] | None:
    for name in candidates:
        candidate = assets.get(name)
        if candidate and candidate.get("href"):
            return candidate
    return None


def _raster_scale_offset(asset: dict[str, Any]) -> tuple[float, float]:
    """Read scale/offset from STAC raster:bands metadata when available."""
    bands = asset.get("raster:bands") or asset.get("extra_fields", {}).get("raster:bands") or []
    if not bands:
        return 1.0, 0.0
    return float(bands[0].get("scale", 1.0)), float(bands[0].get("offset", 0.0))


def _stretch_uint8(
    values: np.ndarray,
    valid_mask: np.ndarray,
    percentiles: tuple[float, float] = (2.0, 98.0),
) -> np.ndarray:
    """Apply deterministic percentile display stretching to one float band."""
    low_p, high_p = percentiles
    if not (0 <= low_p < high_p <= 100):
        raise ValueError("percentiles must satisfy 0 <= low < high <= 100")
    finite_mask = np.isfinite(values)
    valid = values[valid_mask & finite_mask]
    if valid.size == 0:
        raise ValueError("Cannot stretch a band with no valid pixels")
    low, high = np.percentile(valid, [low_p, high_p])
    if not np.isfinite(low) or not np.isfinite(high) or high <= low:
        return np.zeros(values.shape, dtype=np.uint8)
    output = np.zeros(values.shape, dtype=np.uint8)
    scaled = (values[finite_mask] - low) / (high - low)
    output[finite_mask] = np.clip(scaled * 255.0, 0, 255).astype(np.uint8)
    return output


def _read_cropped_band(
    asset: dict[str, Any],
    boundary: gpd.GeoDataFrame,
    *,
    reference_shape: tuple[int, int] | None = None,
    reference_transform: Any = None,
    reference_crs: Any = None,
    resampling: Resampling = Resampling.bilinear,
    apply_scale: bool = True,
) -> tuple[np.ndarray, Any, Any]:
    with rasterio.open(asset["href"]) as source:
        if source.crs is None:
            raise ValueError("Sentinel-2 raster asset has no CRS")
        projected_boundary = boundary.to_crs(source.crs)
        geometries = [mapping(unary_union(projected_boundary.geometry))]
        cropped, transform = mask(source, geometries, crop=True, filled=False)
        data = cropped[0].astype(np.float32).filled(np.nan)
        if apply_scale:
            scale, offset = _raster_scale_offset(asset)
            data = data * scale + offset

        if reference_shape is None:
            return data, transform, source.crs

        aligned = np.full(reference_shape, np.nan, dtype=np.float32)
        reproject(
            source=data,
            destination=aligned,
            src_transform=transform,
            src_crs=source.crs,
            src_nodata=np.nan,
            dst_transform=reference_transform,
            dst_crs=reference_crs,
            dst_nodata=np.nan,
            resampling=resampling,
        )
        return aligned, reference_transform, reference_crs


def download_sentinel2_rgb(
    scene: dict[str, Any],
    boundary_path: Path,
    output_path: Path,
    *,
    target_crs: str = "EPSG:4326",
    max_dimension: int = 4096,
    percentiles: tuple[float, float] = (2.0, 98.0),
    context_buffer_m: int = 0,
) -> dict[str, Any]:
    """Read B04/B03/B02 COGs, clip to a real boundary, and write RGB PNG.

    Cloud fraction is calculated over the AOI from the SCL classes 8, 9, and
    10 (medium/high probability cloud and thin cirrus). If SCL is absent, the
    metadata explicitly marks AOI cloud assessment unavailable.
    """
    if max_dimension < 256:
        raise ValueError("max_dimension must be at least 256")
    if context_buffer_m < 0:
        raise ValueError("context_buffer_m must be nonnegative")
    from pyproj import CRS
    if CRS.from_user_input(target_crs).to_epsg() != 4326:
        raise ValueError("target_crs must be EPSG:4326 because output coordinates are longitude/latitude")

    assets = scene.get("assets") or {}
    required = {colour: _asset(assets, names) for colour, names in BAND_CANDIDATES.items()}
    missing = [colour for colour, value in required.items() if value is None]
    if missing:
        raise ValueError(f"Scene is missing required RGB assets: {', '.join(missing)}")

    boundary_path = Path(boundary_path)
    output_path = Path(output_path)
    if not boundary_path.is_file():
        raise FileNotFoundError(f"Boundary file not found: {boundary_path}")
    boundary = gpd.read_file(boundary_path)
    if boundary.crs is None or boundary.empty:
        raise ValueError("Boundary must be non-empty and have a declared CRS")

    image_boundary = boundary
    if context_buffer_m:
        metric_crs = boundary.estimate_utm_crs()
        west, south, east, north = boundary.to_crs(metric_crs).total_bounds
        extent = box(west - context_buffer_m, south - context_buffer_m, east + context_buffer_m, north + context_buffer_m)
        image_boundary = gpd.GeoDataFrame(geometry=[extent], crs=metric_crs)

    red, source_transform, source_crs = _read_cropped_band(required["red"], image_boundary)
    source_shape = red.shape
    green, _, _ = _read_cropped_band(
        required["green"], image_boundary, reference_shape=source_shape,
        reference_transform=source_transform, reference_crs=source_crs,
    )
    blue, _, _ = _read_cropped_band(
        required["blue"], image_boundary, reference_shape=source_shape,
        reference_transform=source_transform, reference_crs=source_crs,
    )

    valid = np.isfinite(red) & np.isfinite(green) & np.isfinite(blue)

    scl_asset = _asset(assets, SCL_CANDIDATES)
    cloud_fraction = None
    shadow_fraction = None
    if scl_asset is not None:
        scl, _, _ = _read_cropped_band(
            scl_asset, image_boundary, reference_shape=source_shape,
            reference_transform=source_transform, reference_crs=source_crs,
            resampling=Resampling.nearest, apply_scale=False,
        )
        aoi_mask = geometry_mask(
            boundary.to_crs(source_crs).geometry, out_shape=source_shape, transform=source_transform, invert=True,
        )
        scl_valid = np.isfinite(scl) & valid & aoi_mask
        if np.any(scl_valid):
            cloud_fraction = float(np.isin(scl[scl_valid].astype(np.uint8), [8, 9, 10]).mean())
            shadow_fraction = float((scl[scl_valid].astype(np.uint8) == 3).mean())

    # Use valid clear pixels for display statistics when SCL is available.
    stretch_mask = valid.copy()
    if scl_asset is not None:
        scl_pixel_valid = np.isfinite(scl)
        scl_classes = np.zeros(scl.shape, dtype=np.uint8)
        scl_classes[scl_pixel_valid] = scl[scl_pixel_valid].astype(np.uint8)
        clear = scl_pixel_valid & ~np.isin(scl_classes, [3, 8, 9, 10, 11])
        if np.count_nonzero(clear & valid) >= 100:
            stretch_mask &= clear

    red8 = _stretch_uint8(red, stretch_mask, percentiles)
    green8 = _stretch_uint8(green, stretch_mask, percentiles)
    blue8 = _stretch_uint8(blue, stretch_mask, percentiles)
    rgb = np.stack([red8, green8, blue8], axis=-1)
    height, width = rgb.shape[:2]
    left, bottom, right, top = array_bounds(height, width, source_transform)
    dst_transform, dst_width, dst_height = calculate_default_transform(
        source_crs, target_crs, width, height, left, bottom, right, top,
    )
    ratio = min(1.0, max_dimension / max(dst_width, dst_height))
    bounded_width = max(1, round(dst_width * ratio))
    bounded_height = max(1, round(dst_height * ratio))
    from affine import Affine
    dst_transform = dst_transform @ Affine.scale(dst_width / bounded_width, dst_height / bounded_height)

    destination = np.zeros((bounded_height, bounded_width, 4), dtype=np.uint8)
    for channel in range(3):
        reproject(
            source=rgb[:, :, channel],
            destination=destination[:, :, channel],
            src_transform=source_transform,
            src_crs=source_crs,
            dst_transform=dst_transform,
            dst_crs=target_crs,
            resampling=Resampling.bilinear,
        )
    reproject(
        source=valid.astype(np.uint8) * 255,
        destination=destination[:, :, 3],
        src_transform=source_transform, src_crs=source_crs,
        dst_transform=dst_transform, dst_crs=target_crs,
        resampling=Resampling.nearest,
    )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(destination).save(output_path, format="PNG")

    west, south, east, north = array_bounds(bounded_height, bounded_width, dst_transform)
    corners = [
        [float(west), float(north)],
        [float(east), float(north)],
        [float(east), float(south)],
        [float(west), float(south)],
    ]
    acquisition_datetime = scene.get("acquisition_datetime")
    acquisition_year = acquisition_datetime[:4] if acquisition_datetime else None
    attribution = (
        f"Contains modified Copernicus Sentinel data {acquisition_year}"
        if acquisition_year
        else "Contains modified Copernicus Sentinel data; acquisition year unavailable"
    )
    metadata = {
        "schema_version": "1.0",
        "source": "Copernicus Sentinel-2 Level-2A via Element 84 Earth Search",
        "license": "Copernicus Sentinel data legal notice (free, full and open)",
        "license_url": "https://cds.climate.copernicus.eu/licences/ec-sentinel",
        "attribution": attribution,
        "scene_id": scene.get("scene_id"),
        "collection_id": scene.get("collection_id"),
        "acquisition_datetime": scene.get("acquisition_datetime"),
        "scene_cloud_cover_percent": scene.get("scene_cloud_cover_percent"),
        "aoi_cloud_fraction": cloud_fraction,
        "aoi_cloud_assessment": "SCL classes 8, 9, 10" if cloud_fraction is not None else "unavailable: no usable SCL asset",
        "aoi_shadow_fraction": shadow_fraction,
        "source_resolution_m": 10,
        "context_buffer_m": context_buffer_m,
        "bands": {
            colour: {
                "asset_href": required[colour]["href"],
                "scale": _raster_scale_offset(required[colour])[0],
                "offset": _raster_scale_offset(required[colour])[1],
            }
            for colour in ("red", "green", "blue")
        },
        "image_path": output_path.name,
        "target_crs": target_crs,
        "width": bounded_width,
        "height": bounded_height,
        "coordinates": corners,
        "processing": [
            "AOI polygon reprojected to each source raster CRS",
            "COG windows clipped to the AOI" if not context_buffer_m else
            f"COG windows cropped to the study bounding box with {context_buffer_m} m of surrounding context",
            "STAC raster:bands scale and offset applied when present",
            f"RGB display stretch using percentiles {percentiles}",
            "Reprojected to target CRS and bounded to max_dimension",
            "Missing raster pixels are transparent",
        ],
        "limitations": [
            "10 m optical imagery provides neighbourhood context, not household identification",
            "Cloud fraction is an SCL class estimate over valid AOI pixels, not a manual cloud interpretation",
        ],
    }
    metadata_path = output_path.with_suffix(".metadata.json")
    metadata_path.write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    return metadata
