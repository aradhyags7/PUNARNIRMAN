"""Precompute a validated massing catalog for the published Dharavi demo."""

from __future__ import annotations

import hashlib
import json
import sys
from dataclasses import asdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from app.geospatial.building_envelopes import (
    METRIC_CRS, EnvelopeRules, build_layout, existing_context, projected_blocks, road_exclusions,
)
from app.schemas import LandStatus, Scenario

DATA = ROOT / "data" / "processed" / "dharavi"
DEFAULT_SCENARIO = ROOT / "data" / "synthetic" / "dharavi_spatial_demo.json"
OUTPUT = DATA / "digital_twin.json"


def build_catalog(scenario_path: Path, data_dir: Path) -> dict:
    inputs = {
        "blocks": data_dir / "blocks.geojson",
        "roads": data_dir / "roads.geojson",
        "existing": data_dir / "buildings_published_min.geojson",
    }
    # Hash normalized source text so Windows and Linux checkouts agree.
    sources = {name: path.read_text(encoding="utf-8").encode("utf-8") for name, path in inputs.items()}
    geodata = {name: json.loads(data)["features"] for name, data in sources.items()}
    scenario = Scenario.model_validate_json(scenario_path.read_bytes())
    blocks = projected_blocks(geodata["blocks"])
    rules = EnvelopeRules()
    excluded = road_exclusions(geodata["roads"], rules)
    layouts = []
    for block in scenario.blocks:
        if not block.required_redevelopment or block.land_status is not LandStatus.SCENARIO_APPROVED:
            continue
        for config in block.configurations:
            entry = {
                "block_id": block.block_id, "geometry_id": block.geometry_id,
                "configuration_id": config.configuration_id, "height_m": config.height_m,
                "target_gfa_m2": config.gross_floor_area_m2, "rehab_capacity": config.rehab_capacity.as_dict(),
                "provenance_ref": config.provenance_ref,
            }
            if block.geometry_id in blocks and config.height_m and config.gross_floor_area_m2:
                envelopes, validation = build_layout(
                    blocks[block.geometry_id], excluded, config.height_m, config.gross_floor_area_m2, rules,
                )
            else:
                envelopes, validation = [], {"status": "unavailable", "reason": "Block geometry or configuration dimensions are missing."}
            features = []
            for number, (geometry, footprint) in enumerate(envelopes, 1):
                identifier = f"{block.block_id}-{config.configuration_id}-{number:02}"
                features.append({
                    "type": "Feature", "id": identifier, "geometry": geometry,
                    "properties": {
                        "building_id": identifier, "block_id": block.block_id, "geometry_id": block.geometry_id,
                        "configuration_id": config.configuration_id, "height_m": config.height_m,
                        "floors": validation["floors"], "footprint_area_m2": footprint,
                        "gross_floor_area_m2": round(footprint * validation["floors"], 3),
                        "building_use": "rehabilitation", "geometry_source": "procedural_scenario_envelope",
                        "height_source": config.provenance_ref, "is_conceptual": True,
                    },
                })
            layouts.append({**entry, "validation": validation, "features": features})
    return {
        "schema_version": "1.0", "scenario_id": scenario.scenario_id, "metric_crs": METRIC_CRS,
        "source_sha256": {key: hashlib.sha256(value).hexdigest() for key, value in sources.items()},
        "rules": asdict(rules), "existing": existing_context(geodata["existing"], blocks),
        "layouts": layouts,
    }


if __name__ == "__main__":
    catalog = build_catalog(DEFAULT_SCENARIO, DATA)
    OUTPUT.write_text(json.dumps(catalog, separators=(",", ":")) + "\n", encoding="utf-8")
    for layout in catalog["layouts"]:
        check = layout["validation"]
        print(layout["block_id"], layout["configuration_id"], check["status"], len(layout["features"]),
              check.get("gfa_difference_m2", check.get("reason")))
