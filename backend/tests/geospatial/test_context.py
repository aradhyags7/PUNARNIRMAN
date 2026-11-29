"""Validate cached surrounding Dharavi OSM context layers."""

from __future__ import annotations

import json
from pathlib import Path

import shapely
from pyproj import Transformer
from shapely.geometry import shape
from shapely.ops import unary_union

ROOT = Path(__file__).resolve().parents[3]
DATA = ROOT / "data" / "processed" / "dharavi"
TO_METRES = Transformer.from_crs("EPSG:4326", "EPSG:32643", always_xy=True)


def _project(geom):
    return shapely.transform(geom, TO_METRES.transform, interleaved=False)


def test_surrounding_context_layers_are_valid_and_disjoint_from_study_area():
    boundary_fc = json.loads((DATA / "boundary.geojson").read_text(encoding="utf-8"))
    study_m = shapely.make_valid(_project(unary_union([shape(f["geometry"]) for f in boundary_fc["features"]])))

    ctx_blds = json.loads((DATA / "context_buildings.geojson").read_text(encoding="utf-8"))
    ctx_roads = json.loads((DATA / "context_roads.geojson").read_text(encoding="utf-8"))
    ctx_rails = json.loads((DATA / "context_railways.geojson").read_text(encoding="utf-8"))
    prov = json.loads((DATA / "context.provenance.json").read_text(encoding="utf-8"))

    assert len(ctx_blds["features"]) == prov["counts"]["context_buildings"] > 1000
    assert len(ctx_roads["features"]) == prov["counts"]["context_roads"] > 100
    assert len(ctx_rails["features"]) == prov["counts"]["context_railways"] >= 1

    for feat in ctx_blds["features"]:
        props = feat["properties"]
        assert props["is_study_area"] is False
        assert props["height_m"] >= 2.0
        geom_m = _project(shape(feat["geometry"]))
        assert geom_m.is_valid and not geom_m.is_empty
        assert geom_m.intersection(study_m).area < 0.05

    for feat in ctx_roads["features"] + ctx_rails["features"]:
        geom = shape(feat["geometry"])
        assert geom.is_valid and not geom.is_empty
