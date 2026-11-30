"""Bounded OpenFreeMap fallback for geographic analysis when Overpass is unavailable."""
from __future__ import annotations

from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from hashlib import sha256
import json
import math
from pathlib import Path
import re
from tempfile import NamedTemporaryFile

import pyogrio
import requests
import shapely
from pyproj import Transformer

from app.geospatial.building_envelopes import project


INDEX = "https://tiles.openfreemap.org/planet"
TEMPLATE = re.compile(r"https://tiles\.openfreemap\.org/planet/([a-zA-Z0-9_-]{8,64})/\{z\}/\{x\}/\{y\}\.pbf")
ZOOM = 14
MAX_TILES = 16
MAX_TILE_BYTES = 2 * 1024 * 1024
WORLD_EDGE_M = math.pi * 6378137
TO_TILE = Transformer.from_crs(4326, 3857, always_xy=True)
FROM_TILE = Transformer.from_crs(3857, 4326, always_xy=True)
LAYERS = ("building", "transportation", "water", "waterway", "poi")
OUTPUT_LAYERS = ("buildings", "roads", "railways", "water", "facilities")


def cache_file(cache: Path, bounds):
    key = sha256(("openfreemap-z14-v1:" + ",".join(f"{value:.9f}" for value in bounds)).encode()).hexdigest()
    return cache / f"{key}.json"


def _tiles(bounds):
    west, south, east, north = bounds
    size = 1 << ZOOM

    def x(lon):
        return min(size - 1, max(0, math.floor((lon + 180) * size / 360)))

    def y(lat):
        return min(size - 1, max(0, math.floor((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) * size / 2)))

    coordinates = [(col, row) for col in range(x(west), x(east) + 1) for row in range(y(north), y(south) + 1)]
    if len(coordinates) > MAX_TILES:
        raise ValueError("The area requires too many vector tiles. Select a more compact boundary.")
    return coordinates


def _download(url, limit, user_agent):
    with requests.get(url, headers={"User-Agent": user_agent}, stream=True,
                      allow_redirects=False, timeout=(4, 8)) as response:
        if response.status_code == 204:
            return b""
        if response.status_code != 200:
            raise ValueError(f"Vector source returned HTTP {response.status_code}.")
        data = bytearray()
        for chunk in response.iter_content(32_768):
            data.extend(chunk)
            if len(data) > limit:
                raise ValueError("The vector data exceeded the download limit.")
        if not data:
            raise ValueError("The vector source returned an empty response.")
    return bytes(data)


def _kind(layer, tags, geometry_type):
    if layer == "building":
        return "buildings" if geometry_type in ("Polygon", "MultiPolygon") else None
    if layer in ("water", "waterway"):
        return "water" if tags.get("brunnel") != "tunnel" else None
    category = tags.get("class")
    if layer == "poi":
        return "facilities" if category in ("hospital", "clinic", "school", "police", "fire_station") else None
    if geometry_type not in ("LineString", "MultiLineString") or tags.get("brunnel") == "tunnel":
        return None
    if category in ("rail", "transit"):
        return "railways" if tags.get("subclass") != "subway" else None
    if category in ("motorway", "trunk", "primary", "secondary", "tertiary", "minor", "service", "track", "path"):
        return "roads"
    return None


def _properties(kind, tags):
    properties = {"source": "OpenStreetMap via OpenFreeMap"}
    if isinstance(tags.get("class"), str):
        properties["class"] = tags["class"]
    if isinstance(tags.get("name"), str):
        properties["name"] = tags["name"]
    if kind == "buildings":
        height = tags.get("render_height")
        if isinstance(height, (float, int)) and 1 <= height <= 250:
            properties.update(height_m=float(height), height_source="OpenMapTiles render height")
            base = tags.get("render_min_height")
            if isinstance(base, (float, int)) and 0 < base < height:
                properties["min_height_m"] = float(base)
        if tags.get("hide_3d") in (True, "true", "1"):
            properties["hide_3d"] = True
    return properties


def _features(data, tile, extent):
    if not data:
        return
    x, y = tile
    size_m = 2 * WORLD_EDGE_M / (1 << ZOOM)
    west, north = x * size_m - WORLD_EDGE_M, WORLD_EDGE_M - y * size_m
    clip = extent.intersection(shapely.box(west, north - size_m, west + size_m, north))
    if clip.is_empty:
        return
    shapely.prepare(clip)
    left, bottom, right, top = clip.bounds
    available = {row[0] for row in pyogrio.list_layers(data)}
    for layer in LAYERS:
        if layer not in available:
            continue
        # Simplified tile rings can be invalid. Repair them before clipping at the tile seam.
        frame = pyogrio.read_dataframe(data, layer=layer, X=x, Y=y, Z=ZOOM, CLIP="NO")
        for geometry, tags in zip(frame.geometry, frame.drop(columns=frame.geometry.name).to_dict("records"), strict=True):
            if geometry is None or geometry.is_empty:
                continue
            west, south, east, north = geometry.bounds
            if west > right or east < left or south > top or north < bottom:
                continue
            kind = _kind(layer, tags, geometry.geom_type)
            if kind is None:
                continue
            raw_id = tags.get("mvt_id")
            identifier = str(int(raw_id)) if isinstance(raw_id, (int, float)) and math.isfinite(raw_id) and raw_id > 0 else (
                sha256(geometry.wkb).hexdigest()[:20]
            )
            geometry = shapely.make_valid(geometry).intersection(clip)
            if not geometry.is_empty:
                yield kind, f"ofm-{layer}-{identifier}", geometry, _properties(kind, tags)


def load(extent, cache, user_agent, max_features):
    from .geography import feature

    path = cache_file(cache, extent.bounds)
    if path.is_file():
        try:
            return json.loads(path.read_bytes())
        except json.JSONDecodeError:
            pass
    coordinates = _tiles(extent.bounds)
    metadata = json.loads(_download(INDEX, 128_000, user_agent))
    template = next((url for url in metadata.get("tiles", []) if isinstance(url, str) and TEMPLATE.fullmatch(url)), None)
    if template is None:
        raise ValueError("The vector provider did not advertise an expected tile URL.")
    projected = project(extent, TO_TILE)
    grouped = defaultdict(list)
    properties = {}

    def get_tile(pair):
        return _download(template.format(z=ZOOM, x=pair[0], y=pair[1]), MAX_TILE_BYTES, user_agent)

    with ThreadPoolExecutor(max_workers=4) as pool:
        for tile, data in zip(coordinates, pool.map(get_tile, coordinates), strict=True):
            for kind, identifier, geometry, tags in _features(data, tile, projected):
                key = (kind, identifier)
                grouped[key].append(geometry)
                properties[key] = tags
                if len(grouped) > max_features:
                    raise ValueError("The vector extract exceeded the feature limit. Select a smaller boundary.")
    layers = {layer: [] for layer in OUTPUT_LAYERS}
    for (kind, identifier), parts in grouped.items():
        geometry = shapely.union_all(parts) if len(parts) > 1 else parts[0]
        if kind in ("roads", "railways") and geometry.geom_type == "MultiLineString":
            geometry = shapely.line_merge(geometry)
        layers[kind].append(feature(project(geometry, FROM_TILE), identifier, **properties[(kind, identifier)]))
    result = {"layers": layers, "snapshot": TEMPLATE.fullmatch(template)[1], "tile_count": len(coordinates),
              "retrieved_at": datetime.now(timezone.utc).isoformat()}
    cache.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=cache, delete=False) as temporary:
        temporary.write(json.dumps(result, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    try:
        Path(temporary.name).replace(path)
    finally:
        Path(temporary.name).unlink(missing_ok=True)
    return result
