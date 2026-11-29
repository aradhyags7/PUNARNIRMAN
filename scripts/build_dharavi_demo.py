"""Build a reproducible synthetic planning scenario linked to published Dharavi block IDs."""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from app.schemas import Block, BlockConfiguration, HousingCounts, ProvenanceRecord, Scenario

SCENARIO = ROOT / "data" / "synthetic" / "dharavi_spatial_demo.json"
BLOCKS = ROOT / "data" / "processed" / "dharavi" / "blocks.geojson"
PROVENANCE = "DHARAVI_DEMO_ASSUMPTIONS_V2"


def build_demo() -> Scenario:
    features = json.loads(BLOCKS.read_text(encoding="utf-8"))["features"]
    areas = {feature["properties"]["block_id"]: feature["properties"]["area_m2"] for feature in features}
    published_ids = sorted(feature["properties"]["block_id"] for feature in features)
    if len(published_ids) != len(set(published_ids)) or len(published_ids) < 8:
        raise ValueError("The published geometry must contain at least eight uniquely identified blocks")
    # Sample by stable identifier only. Geometry metrics are never proxies for households or eligibility.
    block_ids = [published_ids[i * (len(published_ids) - 1) // 7] for i in range(8)]
    blocks = []
    for index, block_id in enumerate(block_ids):
        standard = (28, 40, 36, 27, 42, 33, 38, 31)[index]
        accessible = (3, 4, 5, 2, 5, 2, 4, 3)[index]
        livelihood = (6, 8, 7, 5, 8, 6, 7, 6)[index]
        cost = (42, 56, 49, 45, 60, 48, 56, 44)[index] * 1_000_000
        revenue = cost + (12, 14, 10, 15, 13, 11, 12, 11)[index] * 1_000_000
        capacity = HousingCounts(standard=standard + 16, accessible=accessible + 2, livelihood=livelihood + 3)
        gross_floor_area = 52 * capacity.total()
        # Taller concept on the smallest site. Descriptive geometry assumptions only.
        floors = 16 if areas[block_id] < 1_000 else 6 + index % 3
        blocks.append(Block(
            block_id=block_id, geometry_id=block_id,
            land_status="scenario_approved", required_redevelopment=True,
            existing_households=HousingCounts(standard=standard, accessible=accessible, livelihood=livelihood),
            provenance_ref=PROVENANCE,
            configurations=[
                BlockConfiguration(
                    configuration_id="Standard", duration_periods=2, crew_requirement=1,
                    rehab_capacity=capacity, total_cost_inr=cost, sale_revenue_inr=revenue,
                    livelihood_penalty=1, height_m=round(floors * 3.2, 2),
                    gross_floor_area_m2=gross_floor_area, provenance_ref=PROVENANCE,
                ),
                BlockConfiguration(
                    configuration_id="Accelerated", duration_periods=1, crew_requirement=2,
                    rehab_capacity=capacity, total_cost_inr=cost + 9_000_000, sale_revenue_inr=revenue,
                    livelihood_penalty=2, height_m=round((floors + 1) * 3.2, 2),
                    gross_floor_area_m2=gross_floor_area, provenance_ref=PROVENANCE,
                ),
            ],
        ))
    return Scenario(
        scenario_id="DHARAVI_SPATIAL_DEMO", name="Dharavi spatial demonstration",
        dataset_kind="synthetic", horizon_periods=16, initial_capital_inr=175_000_000,
        max_parallel_crews=2, starter_housing=HousingCounts(standard=64, accessible=9, livelihood=15),
        blocks=blocks,
        provenance=[ProvenanceRecord(
            id=PROVENANCE, category="synthetic", source_name="PUNARNIRMAN demonstration assumptions",
            method="Eight identifiers sampled from published blocks. Household, cost, sale and capacity values are synthetic. Concept envelopes assume 52 m² gross floor area per rehabilitation unit and a 3.2 m floor-to-floor height.",
            limitations=[
                "Scope is the provisional Kumbhar Wada study area. Geometry is sourced independently.",
                "Values are not household observations, construction quotations, or estimates of real Dharavi conditions.",
                "Scenario approval is hypothetical and creates no legal eligibility, land access, or resident consent.",
                "Starter housing is assumed to be available. Its actual locations are unknown.",
                "Concept heights and floor area are scenario inputs. No commercial allotment, floor plan, structural or statutory constraint is inferred.",
            ],
        )],
    )


if __name__ == "__main__":
    SCENARIO.write_text(build_demo().model_dump_json(indent=2) + "\n", encoding="utf-8")
    print(SCENARIO)
