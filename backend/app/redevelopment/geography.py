"""Bounded study processing and reproducible, metre-based partitioning."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from functools import lru_cache
from hashlib import sha256
import json
import math
from pathlib import Path

import requests
import shapely
from pyproj import CRS, Transformer
from shapely.geometry import GeometryCollection, LineString, MultiPolygon, Polygon, box, mapping, shape
from shapely.ops import split, unary_union

from app.config import REPO_ROOT
from app.geospatial.building_envelopes import polygons, project

DATA = REPO_ROOT / "data" / "processed" / "dharavi"
OSM = ("https://overpass.private.coffee/api/interpreter", "https://overpass-api.de/api/interpreter")
USER_AGENT = "PUNARNIRMAN/2.0 (https://github.com/aradhyags7/PUNARNIRMAN)"
MAX_CONTEXT_FEATURES = 8000


def feature(geometry, identifier, **properties):
    return {"type": "Feature", "id": identifier, "geometry": mapping(geometry), "properties": properties}


def collection(items):
    return {"type": "FeatureCollection", "features": list(items)}


def checked_boundary(value, *, min_area=1200):
    if value.get("type") == "Feature":
        value = value.get("geometry")
    if not isinstance(value, dict) or value.get("type") not in ("Polygon", "MultiPolygon"):
        raise ValueError("Select a WGS84 Polygon or MultiPolygon.")
    # Reject open rings and repeated input vertices before Shapely normalizes them.
    coordinates = value.get("coordinates", [])
    parts = [coordinates] if value["type"] == "Polygon" else coordinates
    total_points = 0
    try:
        for part in parts:
            for ring in part:
                pairs = [tuple(point) for point in ring]
                total_points += len(pairs)
                if len(pairs) < 4 or pairs[0] != pairs[-1] or len(set(pairs[:-1])) != len(pairs) - 1:
                    raise ValueError("Close each ring and remove duplicate vertices.")
                if any(len(pair) != 2 or any(not isinstance(v, (int, float)) or not math.isfinite(v) for v in pair)
                       or not -180 <= pair[0] <= 180 or not -80 <= pair[1] <= 84 for pair in pairs):
                    raise ValueError("Use longitude, latitude in WGS84 within the supported UTM latitude range.")
        if total_points > 500:
            raise ValueError("A boundary may contain at most 500 vertices.")
        geo = shape(value)
    except (TypeError, KeyError, shapely.GEOSException) as exc:
        raise ValueError("Invalid polygon coordinate structure.") from exc
    if geo.is_empty or not geo.is_valid:
        raise ValueError("The boundary is empty, self-intersecting, or contains invalid rings.")
    west, south, east, north = geo.bounds
    if east - west > 0.08 or north - south > 0.08:
        raise ValueError("Select a neighbourhood no wider than 0.08 degrees in either dimension.")
    metric, _, _ = transforms(geo)
    if not min_area <= metric.area <= 1_000_000:
        raise ValueError(f"Select an area between {min_area / 10000:g} and 100 hectares.")
    return geo


def transforms(geometry):
    near = geometry.centroid
    zone = min(60, max(1, int((near.x + 180) // 6) + 1))
    epsg = (32600 if near.y >= 0 else 32700) + zone
    crs = CRS.from_epsg(epsg)
    forward = Transformer.from_crs(4326, crs, always_xy=True)
    inverse = Transformer.from_crs(crs, 4326, always_xy=True)
    return project(geometry, forward), forward, inverse


def facts(geometry):
    metric, forward, _ = transforms(geometry)
    return {"area_m2": round(metric.area, 2), "perimeter_m": round(metric.length, 2),
            "bounds": list(geometry.bounds), "metric_crs": forward.target_crs.to_string()}


@lru_cache(maxsize=1)
def published_geometry():
    def read(name):
        return json.loads((DATA / name).read_bytes())

    context = read("context.provenance.json")
    return context, {
        "buildings": read("buildings_published_min.geojson")["features"] + read("context_buildings.geojson")["features"],
        "roads": read("context_roads.geojson")["features"] + read("roads.geojson")["features"],
        "railways": read("context_railways.geojson")["features"],
        "water": [], "facilities": [],
    }, read("satellite_rgb.metadata.json")


def _osm(bounds, cache: Path):
    key = sha256(("osm-v1:" + ",".join(f"{v:.6f}" for v in bounds)).encode()).hexdigest()
    path = cache / (key + ".json")
    if path.is_file():
        return json.loads(path.read_bytes())
    west, south, east, north = bounds
    window = f"{south:.6f},{west:.6f},{north:.6f},{east:.6f}"
    query = ("[out:json][timeout:8][maxsize:25000000];("
             + "".join(f"way[{tag}]({window});" for tag in (
                 "building", "highway", "railway", '"natural"="water"', "waterway", '"landuse"="reservoir"',
                 '"amenity"~"school|hospital|clinic|police|fire_station"',
             ))
             + f'node["amenity"~"school|hospital|clinic|police|fire_station"]({window});'
             + ");out geom 8001;")
    raw = None
    for endpoint in OSM:
        try:
            with requests.get(endpoint, params={"data": query}, headers={"User-Agent": USER_AGENT}, timeout=(4, 10),
                              stream=True, allow_redirects=False) as response:
                response.raise_for_status()
                data = bytearray()
                for chunk in response.iter_content(32768):
                    data.extend(chunk)
                    if len(data) > 12_000_000:
                        raise ValueError("The public source exceeded the 12 MB limit. Choose a smaller area.")
            result = json.loads(data)
            if "elements" not in result or result.get("remark"):
                continue
            if len(result["elements"]) > MAX_CONTEXT_FEATURES:
                raise ValueError("The extract exceeded the feature limit. Choose a smaller area.")
            raw = {**result, "provider": endpoint}
            break
        except (requests.RequestException, json.JSONDecodeError):
            continue
    if raw is None:
        raise ValueError("Neither public OpenStreetMap endpoint returned a complete extract. Try again or choose a smaller area.")
    cache.mkdir(exist_ok=True, parents=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(raw, separators=(",", ":")), encoding="utf-8")
    temporary.replace(path)
    return raw


def _osm_layers(raw):
    from shapely.geometry import Point

    layers = {key: [] for key in ("buildings", "roads", "railways", "water", "facilities")}
    for element in raw["elements"]:
        tags = element.get("tags", {})
        coordinates = [(p["lon"], p["lat"]) for p in element.get("geometry", [])]
        identifier = f'osm-{element["type"]}-{element["id"]}'
        kind = ("buildings" if "building" in tags else "roads" if "highway" in tags else "railways" if "railway" in tags
                else "water" if "waterway" in tags or tags.get("natural") == "water" or tags.get("landuse") == "reservoir"
                else "facilities")
        if element["type"] == "node":
            geometry = Point(element["lon"], element["lat"])
        elif len(coordinates) >= 4 and coordinates[0] == coordinates[-1] and kind in ("buildings", "water", "facilities"):
            geometry = shapely.make_valid(Polygon(coordinates))
        elif len(coordinates) >= 2 and kind != "buildings":
            geometry = LineString(coordinates)
        else:
            continue
        record = {"source": "OpenStreetMap", "source_id": str(element["id"]), "name": tags.get("name")}
        if kind == "buildings":
            height = tags.get("height")
            levels = tags.get("building:levels")
            try:
                value = float(str(height).lower().removesuffix("m").strip())
                if 1 <= value <= 250:
                    record.update(height_m=value, height_source="OSM height tag")
            except (ValueError, TypeError):
                try:
                    value = float(levels) * 3.2
                    if 1 <= value <= 250:
                        record.update(height_m=value, height_source="OSM floors × illustrative 3.2 m")
                except (ValueError, TypeError):
                    pass
        layers[kind].append(feature(geometry, identifier, **record))
    return layers


def _clip(items, extent, kind):
    seen = set()
    for item in items:
        properties = item.get("properties", {})
        identifier = str(item.get("id") or properties.get("building_id") or properties.get("road_id") or properties.get("osm_way_id")
                         or sha256(json.dumps(item["geometry"], sort_keys=True).encode()).hexdigest()[:16])
        clipped = shapely.make_valid(shape(item["geometry"])).intersection(extent)
        if clipped.is_empty:
            continue
        if kind == "buildings":
            clipped = unary_union(polygons(clipped))
            if clipped.is_empty:
                continue
        if identifier in seen:
            continue
        seen.add(identifier)
        yield feature(clipped, identifier, **properties)


def harvest(geo, cache: Path, stage=lambda _label: None):
    metric, _, inverse = transforms(geo)
    extent = project(metric.buffer(300).envelope, inverse)
    imagery = None
    if (DATA / "context.provenance.json").is_file():
        context, local, metadata = published_geometry()
        if box(*context["bounds_wgs84"]).covers(geo):
            imagery = metadata if Polygon(metadata["coordinates"]).covers(geo) else None
            return _layers(local, geo, extent), {
                "bounds_wgs84": context["bounds_wgs84"],
                "records": [{"source": "Google Open Buildings V3 (study) and OpenStreetMap (context and infrastructure)",
                             "licences": ["CC BY 4.0", "ODbL 1.0"], "method": "Clipped repository-published snapshots",
                             "limitations": ["Cached OSM data lacks a dedicated water and facilities extract."]}],
                "warnings": ["Cached data has limited geographic coverage. Water and facilities are unassessed."],
            }, imagery
    from .vector_tiles import cache_file, load

    tiles_cache = cache / "openfreemap"
    raw = None
    if not cache_file(tiles_cache, extent.bounds).is_file():
        try:
            raw = _osm(extent.bounds, cache)
        except (ValueError, OSError):
            stage("Overpass unavailable · loading OpenFreeMap vector data")
    else:
        stage("Loading cached OpenFreeMap vector data")
    if raw is None:
        try:
            tiles = load(extent, tiles_cache, USER_AGENT, MAX_CONTEXT_FEATURES)
        except (ValueError, OSError, KeyError, RuntimeError) as error:
            raise ValueError(f"Geographic data unavailable from Overpass and OpenFreeMap. The boundary is saved. {error}") from error
        return _layers(tiles["layers"], geo, extent, split_buildings=True), {
            "records": [{"source": "OpenStreetMap via OpenFreeMap", "licence": "ODbL 1.0",
                         "schema": "OpenMapTiles", "provider": "https://openfreemap.org/",
                         "snapshot": tiles["snapshot"], "retrieved_at": tiles["retrieved_at"],
                         "tile_count": tiles["tile_count"], "method": "Clipped z14 vector features with a 300 m context.",
                         "limitations": ["Vector tiles generalize features. Missing mapped footprints do not establish vacancy."]}],
            "warnings": ["OpenFreeMap fallback. Verify mapped footprints and site constraints with local survey data."],
        }, imagery
    return _layers(_osm_layers(raw), geo, extent), {
        "records": [{"source": "OpenStreetMap via Overpass", "licence": "ODbL 1.0",
                     "snapshot_at": raw.get("osm3s", {}).get("timestamp_osm_base"), "provider": raw.get("provider"),
                     "method": "Bounded way and tagged facility extract, clipped to the boundary and 300 m context.",
                     "limitations": ["Relation-only features may be incomplete. Unsurveyed land restrictions remain unknown."]}],
        "warnings": [],
    }, imagery


def bundled_study_model(geo):
    if not (DATA / "context.provenance.json").is_file():
        return None
    context, layers, _ = published_geometry()
    if not box(*context["bounds_wgs84"]).covers(geo):
        return None
    return collection(_clip(layers["buildings"], geo, "buildings"))


def _layers(raw, geo, extent, *, split_buildings=False):
    layers = {kind: collection(_clip(items, extent, kind)) for kind, items in raw.items()}
    if split_buildings:
        # Low-zoom vector providers can pack disconnected buildings into a single multipolygon.
        footprints = []
        for row in layers["buildings"]["features"]:
            pieces = sorted(polygons(shape(row["geometry"])), key=lambda piece: piece.bounds)
            for index, piece in enumerate(pieces):
                identifier = f'{row["id"]}-{index + 1:03d}' if len(pieces) > 1 else row["id"]
                footprints.append(feature(piece, identifier, **row["properties"]))
                if len(footprints) > MAX_CONTEXT_FEATURES:
                    raise ValueError("The vector extract exceeded the footprint limit. Select a smaller boundary.")
        layers["buildings"] = collection(footprints)
    layers["study_buildings"] = collection(_clip(layers["buildings"]["features"], geo, "buildings"))
    return layers


def exclusions(layers, forward):
    def features_of(kind):
        return [project(shape(item["geometry"]), forward) for item in layers[kind]["features"]]
    return unary_union([unary_union(features_of("water")).buffer(2),
                        unary_union(features_of("railways")).buffer(5)])


def partition(geo, layers, target: int):
    metric, forward, inverse = transforms(geo)
    developable = metric.difference(exclusions(layers, forward))
    if not isinstance(developable, (Polygon, MultiPolygon)) or developable.area < 600:
        raise ValueError("Insufficient land remains after mapped railway and water exclusions.")
    cells = sorted(polygons(developable), key=lambda piece: (-piece.area, piece.centroid.x, piece.centroid.y))
    if len(cells) > 12:
        raise ValueError("The exclusions divide this project into too many disconnected pieces. Narrow the boundary.")
    roads = []
    for item in layers["roads"]["features"]:
        road = project(shape(item["geometry"]), forward)
        if isinstance(road, LineString) and road.length > 30 and road.intersects(metric):
            roads.append(road)
    roads.sort(key=lambda road: -road.length)
    road_divisions = 0
    while len(cells) < target:
        index = max(range(len(cells)), key=lambda i: cells[i].area)
        cell = cells[index]
        west, south, east, north = cell.bounds
        portions = []
        for road in roads[:80]:
            if not road.intersects(cell):
                continue
            parts = polygons(split(cell, road))
            if len(parts) == 2 and min(part.area for part in parts) >= max(450, cell.area * 0.19):
                portions = parts
                road_divisions += 1
                break
        if not portions:
            vertical = east - west >= north - south
            low, high = (west, east) if vertical else (south, north)
            for _ in range(18):
                middle = (low + high) / 2
                left = box(west - 1, south - 1, middle, north + 1) if vertical else box(west - 1, south - 1, east + 1, middle)
                first = cell.intersection(left)
                if first.area < cell.area / 2:
                    low = middle
                else:
                    high = middle
            second = cell.difference(left)
            if min(first.area, second.area) < 450 or not isinstance(first, Polygon) or not isinstance(second, Polygon):
                break
            portions = [first, second]
        cells[index:index + 1] = portions
    cells.sort(key=lambda cell: (round(cell.centroid.y, 1), round(cell.centroid.x, 1)))
    if (any(not cell.is_valid or not metric.buffer(0.001).covers(cell) for cell in cells)
            or abs(sum(cell.area for cell in cells) - unary_union(cells).area) > 0.02
            or developable.symmetric_difference(unary_union(cells)).area > 0.02):
        raise ValueError("Partition validation failed.")
    associations = {i: [] for i in range(len(cells))}
    for building in layers["study_buildings"]["features"]:
        geometry = project(shape(building["geometry"]), forward)
        measures = [(geometry.intersection(cell).area, -index) for index, cell in enumerate(cells)]
        area, owner = max(measures)
        if area > 0:
            associations[-owner].append((building["id"], geometry.area))
    return collection(
        feature(project(cell, inverse), f"B{index + 1:02}", area_m2=round(cell.area, 2),
                building_ids=[identifier for identifier, _ in associations[index]],
                footprint_m2=round(sum(area for _, area in associations[index]), 2),
                area_near_mapped_road_m=round(min((cell.distance(road) for road in roads), default=-1), 1),
                eligibility="unreviewed")
        for index, cell in enumerate(cells)
    ), {"method": "Road-separated regions with balanced geometric subdivision where needed",
        "road_divisions": road_divisions, "target": target, "actual": len(cells), "tolerance_m2": 0.02,
        "excluded_area_m2": round(metric.area - developable.area, 2)}


def analyze(boundary, target, root, stage):
    geo = checked_boundary(boundary)
    stage("Retrieving geographic sources")
    layers, provenance, imagery = harvest(geo, root / "osm-cache", stage)
    stage("Building and checking redevelopment blocks")
    blocks, manifest = partition(geo, layers, target)
    metric, forward, inverse = transforms(geo)
    extent = project(metric.buffer(300).envelope, inverse)
    if "bounds_wgs84" in provenance:
        extent = extent.intersection(box(*provenance["bounds_wgs84"]))
    restricted = exclusions(layers, forward).intersection(project(extent, forward))
    layers["restrictions"] = collection([feature(project(restricted, inverse), "mapped-exclusion",
                                                 source="Mapped railway and water buffers")] if not restricted.is_empty else [])
    if imagery:
        imagery = {**imagery, "url": "/data/processed/dharavi/satellite_rgb.png"}
    elif any(record.get("schema") == "OpenMapTiles" for record in provenance["records"]):
        # Publish the recovered geography without waiting on an independent imagery provider.
        imagery = _cached_satellite(geo, root)
        if not imagery:
            provenance["warnings"].append("Satellite imagery is unavailable for this vector fallback.")
    else:
        stage("Discovering and preparing satellite imagery")
        try:
            imagery = _satellite(geo, root)
        except (ValueError, OSError, KeyError) as error:
            provenance["warnings"].append(f"Satellite crop unavailable: {str(error)[:140]}")
        if not imagery and not any("Satellite" in item for item in provenance["warnings"]):
            provenance["warnings"].append("No covering Sentinel-2 scene was found within the search interval.")
    return {"blocks": blocks, "layers": layers, "provenance": provenance, "partition": manifest,
            "satellite": imagery, "coverage": mapping(extent)}


def _cached_satellite(geo, root):
    key = sha256(geo.wkb).hexdigest()
    directory = root / "satellite" / key
    metadata = directory / "crop.metadata.json"
    if metadata.is_file() and (directory / "crop.png").is_file():
        try:
            return {**json.loads(metadata.read_bytes()), "url": f"/api/v2/imagery/{key}"}
        except (ValueError, OSError):
            return None
    return None


def _satellite(geo, root):
    import rasterio
    from app.geospatial.raster import download_sentinel2_rgb
    from urllib.parse import urlsplit

    cached = _cached_satellite(geo, root)
    if cached:
        return cached
    key = sha256(geo.wkb).hexdigest()
    directory = root / "satellite" / key
    image_path = directory / "crop.png"
    now = datetime.now(timezone.utc)
    response = requests.post("https://earth-search.aws.element84.com/v1/search",
                             json={"collections": ["sentinel-2-l2a"], "bbox": list(geo.bounds), "limit": 12,
                                   "datetime": f"{(now - timedelta(days=120)).isoformat()}/{now.isoformat()}",
                                   "query": {"eo:cloud_cover": {"lte": 25}}}, headers={"User-Agent": USER_AGENT},
                             timeout=(4, 10), allow_redirects=False)
    response.raise_for_status()
    if len(response.content) > 1_500_000:
        raise ValueError("The satellite catalogue response exceeded its limit.")
    items = sorted(response.json()["features"], key=lambda item: item["properties"].get("eo:cloud_cover", 100))
    for item in items:
        if not item.get("geometry") or not shape(item["geometry"]).covers(geo):
            continue
        assets = {}
        for name in ("red", "green", "blue", "scl"):
            asset = item.get("assets", {}).get(name)
            url = urlsplit(asset.get("href", "")) if asset else None
            if url and url.scheme == "https" and url.netloc in {
                "sentinel-cogs.s3.us-west-2.amazonaws.com", "sentinel-cogs.s3.amazonaws.com",
            }:
                assets[name] = asset
        if not {"red", "green", "blue"} <= assets.keys():
            continue
        directory.mkdir(parents=True, exist_ok=True)
        source = directory / "boundary.geojson"
        source.write_text(json.dumps(collection([feature(geo, "study")])), encoding="utf-8")
        props = item["properties"]
        scene = {"scene_id": item["id"], "collection_id": item["collection"],
                 "acquisition_datetime": props["datetime"], "scene_cloud_cover_percent": props.get("eo:cloud_cover"),
                 "assets": assets}
        with rasterio.Env(GDAL_HTTP_TIMEOUT="8", GDAL_HTTP_CONNECTTIMEOUT="4", GDAL_HTTP_MAX_RETRY="0"):
            result = download_sentinel2_rgb(scene, source, image_path, context_buffer_m=300, max_dimension=512)
        return {**result, "url": f"/api/v2/imagery/{key}"}
    return None
