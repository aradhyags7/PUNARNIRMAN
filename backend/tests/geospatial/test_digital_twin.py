import hashlib
import json
import math
from itertools import combinations
from pathlib import Path

from shapely.geometry import box, shape

from app.geospatial.building_envelopes import EnvelopeRules, build_layout, project, projected_blocks, road_exclusions

ROOT = Path(__file__).resolve().parents[3]
DATA = ROOT / "data" / "processed" / "dharavi"


def test_published_envelopes_satisfy_scenario_dimensions_and_site_constraints():
    catalog = json.loads((DATA / "digital_twin.json").read_bytes())
    inputs = {
        "blocks": DATA / "blocks.geojson",
        "roads": DATA / "roads.geojson",
        "existing": DATA / "buildings_published_min.geojson",
    }
    files = {key: path.read_text(encoding="utf-8").encode("utf-8") for key, path in inputs.items()}
    assert catalog["source_sha256"] == {key: hashlib.sha256(value).hexdigest() for key, value in files.items()}
    rules = EnvelopeRules(**catalog["rules"])
    blocks = projected_blocks(json.loads(files["blocks"])["features"])
    roads = road_exclusions(json.loads(files["roads"])["features"], rules)
    demo = json.loads((ROOT / "data" / "synthetic" / "dharavi_spatial_demo.json").read_bytes())
    configurations = {
        (block["block_id"], config["configuration_id"]): config
        for block in demo["blocks"] for config in block["configurations"]
    }
    assert catalog["scenario_id"] == demo["scenario_id"]
    assert len(catalog["layouts"]) == len(configurations) == 16
    assert len(catalog["existing"]) == len(json.loads(files["existing"])["features"]) == 1785
    assert all(item["height_m"] == 4 and item["block_id"] in blocks for item in catalog["existing"].values())
    envelopes_by_block = {}
    for layout in catalog["layouts"]:
        polygon = blocks[layout["geometry_id"]]
        config = configurations.pop((layout["block_id"], layout["configuration_id"]))
        assert layout["validation"]["status"] == "validated"
        assert layout["target_gfa_m2"] == config["gross_floor_area_m2"]
        assert layout["rehab_capacity"] == config["rehab_capacity"]
        envelopes = [project(shape(feature["geometry"])) for feature in layout["features"]]
        assert envelopes
        assert all(env.is_valid and polygon.buffer(-rules.setback_m).covers(env) for env in envelopes)
        assert all(not env.intersects(roads) for env in envelopes)
        assert all(a.distance(b) >= rules.spacing_m for a, b in combinations(envelopes, 2))
        footprint = sum(env.area for env in envelopes)
        floors = layout["validation"]["floors"]
        assert footprint <= polygon.area * rules.max_coverage
        assert math.isclose(footprint * floors, config["gross_floor_area_m2"], rel_tol=0.001)
        for feature in layout["features"]:
            props = feature["properties"]
            assert props["height_m"] == config["height_m"]
            assert math.isclose(props["height_m"], floors * rules.floor_height_m)
            assert props["is_conceptual"]
        for other_id, other_envelopes in envelopes_by_block.items():
            if other_id != layout["block_id"]:
                assert all(env.disjoint(other) for env in envelopes for other in other_envelopes)
        envelopes_by_block.setdefault(layout["block_id"], []).extend(envelopes)
    assert not configurations


def test_impossible_configuration_returns_an_explanation_without_geometry():
    lot = box(500_000, 2_000_000, 500_010, 2_000_010)
    buildings, validation = build_layout(lot, box(0, 0, 1, 1), 6.4, 500, EnvelopeRules())
    assert not buildings
    assert validation["status"] == "unavailable"
    assert "coverage" in validation["reason"]
