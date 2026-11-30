"""Generate capacity-checked, physically representable options from reviewed inputs."""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Literal

from pydantic import Field, model_validator
from shapely.geometry import mapping, shape
from shapely.geometry.base import BaseGeometry
from shapely.ops import unary_union
from pyproj import Transformer

from app.geospatial.building_envelopes import EnvelopeRules, build_layout, project

from .contracts import Block, Configuration, Contract, Scenario, Site, Units
from .geography import checked_boundary, exclusions, transforms


class Households(Contract):
    counts: Units
    evidence: Literal["survey_aggregate", "planner", "illustrative"]
    source: str = Field(min_length=3, max_length=160)
    eligible: bool


class Candidate(Contract):
    name: str = Field(min_length=2, max_length=80)
    geometry: dict
    availability_confirmed: bool
    no_existing_occupancy_confirmed: bool
    utilities_and_access_confirmed: bool
    land_inr: int = Field(ge=0, le=10**10)
    disposition: Literal["retain", "repurpose", "decommission"] = "retain"
    disposition_inr: int = Field(default=0, ge=0, le=10**9)


class Review(Contract):
    households: dict[str, Households]
    sites: list[Candidate] = Field(min_length=1, max_length=4)
    capital_inr: int = Field(ge=0, le=10**13)
    crews: int = Field(ge=1, le=12)
    horizon: int = Field(ge=2, le=32)
    period_months: int = Field(default=6, ge=1, le=12)
    move_in_periods: int = Field(default=0, ge=0, le=3)
    return_periods: int = Field(default=0, ge=0, le=3)
    construction_inr_per_m2: int = Field(gt=0, le=200_000)
    transit_inr_per_m2: int = Field(gt=0, le=200_000)
    demolition_inr_per_m2: int = Field(ge=0, le=20_000)
    infrastructure_inr_per_m2: int = Field(ge=0, le=20_000)
    overhead_bps: int = Field(ge=0, le=5000)
    relocation_inr_per_household: int = Field(ge=0, le=10**7)
    site_operating_inr_per_period: int = Field(ge=0, le=10**9)
    permanent_unit_gross_m2: int = Field(ge=20, le=140)
    transit_unit_gross_m2: int = Field(ge=12, le=80)
    max_permanent_floors: int = Field(ge=1, le=20)
    max_transit_floors: int = Field(ge=1, le=12)
    assumed_fsi: float = Field(ge=0.25, le=10, allow_inf_nan=False)
    site_build_periods: int = Field(default=2, ge=1, le=12)
    site_readiness_periods: int = Field(default=1, ge=0, le=4)
    permanent_readiness_periods: int = Field(default=1, ge=0, le=4)
    contingency_percent: int = Field(default=0, ge=0, le=40)
    larger_transit_percent: int = Field(default=0, ge=0, le=100)
    rate_source: str = Field(min_length=3, max_length=180)

    @model_validator(mode="after")
    def checked_demand(self):
        if not 1 <= len(self.households) <= 12:
            raise ValueError("Review household demand for one to twelve blocks.")
        if not any(block.counts.total() for block in self.households.values()):
            raise ValueError("Provide a positive aggregate household demand.")
        return self


def _massing(geometry, excluded, capacity, unit_area, max_floors, fsi, forward, inverse, *, preferred_floors=2):
    gfa = capacity.total() * unit_area
    if gfa == 0:
        return None, "This configuration has no housing demand or defined floor area."
    if gfa > geometry.area * fsi:
        return None, "Housing floor area exceeds the configured plot ratio."
    rules = EnvelopeRules()
    least = max(min(preferred_floors, max_floors), math.ceil(gfa / (geometry.area * rules.max_coverage)))
    for floors in range(least, max_floors + 1):
        height = round(floors * rules.floor_height_m, 2)
        envelopes, measured = build_layout(geometry, excluded, height, gfa, rules, forward=forward, inverse=inverse)
        if envelopes:
            return (height, gfa, envelopes, measured), None
    return None, "No envelopes fit the configured height, road buffers, setbacks and spacing."


@dataclass(frozen=True)
class SiteContext:
    study: BaseGeometry
    coverage: BaseGeometry
    observed: BaseGeometry
    roads: BaseGeometry
    restricted: BaseGeometry
    forward: Transformer
    inverse: Transformer

    def check(self, value):
        geographic = checked_boundary(value, min_area=250)
        geometry = project(geographic, self.forward)
        overlap = self.observed.intersection(geometry).area
        distance = geometry.distance(self.roads) if not self.roads.is_empty else None
        issues = []
        if not self.coverage.covers(geographic):
            issues.append("Site lies outside the retrieved geographic context.")
        if self.study.intersection(geometry).area > 0.02:
            issues.append("Transit cannot occupy the redevelopment area.")
        if overlap > 0.5:
            issues.append("Mapped building footprints intersect the proposed transit site.")
        if self.restricted.intersection(geometry).area > 0.02:
            issues.append("The transit site intersects a mapped exclusion.")
        if distance is not None and distance > 150:
            issues.append("The site is more than 150 m from a mapped road.")
        return geometry, {"geometry": mapping(geographic), "area_m2": round(geometry.area, 2), "issues": issues,
                          "mapped_overlap_m2": round(overlap, 2),
                          "road_distance_m": round(distance, 1) if distance is not None else None}


def site_context(geo, assets):
    metric, forward, inverse = transforms(geo)
    layers = assets["layers"]
    observed = unary_union([project(shape(row["geometry"]), forward) for row in layers["buildings"]["features"]])
    roads = unary_union([project(shape(row["geometry"]), forward) for row in layers["roads"]["features"]])
    return SiteContext(metric, shape(assets["coverage"]), observed, roads, exclusions(layers, forward), forward, inverse)


def generate(geo, assets, inputs: Review):
    block_features = assets["blocks"]["features"]
    if set(inputs.households) != {block["id"] for block in block_features}:
        raise ValueError("Each generated block needs exactly one household review.")
    context = site_context(geo, assets)
    forward, inverse = context.forward, context.inverse
    no_build = context.roads.buffer(3).union(context.restricted)
    envelopes = {}
    block_status = []
    geographic_blocks = {block["id"]: project(shape(block["geometry"]), forward) for block in block_features}
    blocks = []
    for block in block_features:
        key = block["id"]
        review = inputs.households[key]
        geometry = geographic_blocks[key]
        choices = []
        result = None
        if review.eligible:
            result, reason = _massing(geometry, no_build, review.counts, inputs.permanent_unit_gross_m2,
                                      inputs.max_permanent_floors, inputs.assumed_fsi, forward, inverse, preferred_floors=4)
        else:
            reason = "Development has not been accepted as a scenario assumption."
        if result:
            height, gfa, geometry_rows, measured = result
            shell = gfa * inputs.construction_inr_per_m2
            demolition = round(block["properties"]["footprint_m2"] * inputs.demolition_inr_per_m2)
            infra = round(geometry.area * inputs.infrastructure_inr_per_m2)
            duration = min(16, max(2, math.ceil(gfa / 1200)))
            for identifier, periods, crews, uplift in (("Standard", duration, 1, 0), ("Accelerated", math.ceil(duration / 2), 2, 1200)):
                construction = shell + shell * uplift // 10_000
                choices.append(Configuration(
                    id=identifier, capacity=review.counts, duration=periods, crews=crews, construction_inr=construction,
                    demolition_inr=demolition, infrastructure_inr=infra, geometry_validated=True,
                    overhead_inr=(construction + infra + demolition) * inputs.overhead_bps // 10_000,
                    readiness=inputs.permanent_readiness_periods, height_m=height, gross_floor_area_m2=gfa,
                ))
                envelopes[f"{key}/{identifier}"] = [{"geometry": geom, "footprint_m2": area, "height_m": height}
                                                      for geom, area in geometry_rows]
        block_status.append({"id": key, "geometry_eligibility": reason, "options": [item.id for item in choices],
                             "validation": measured if result else None})
        blocks.append(Block(id=key, households=review.counts, eligible=review.eligible, configurations=choices))

    max_block = max(block.households.total() for block in blocks)
    compatible = Units(**{q: max(getattr(block.households, q) for block in blocks)
                          for q in ("standard", "accessible", "livelihood")})
    sites = []
    site_status = []
    for i, candidate in enumerate(inputs.sites, 1):
        identifier = f"T{i:02}"
        geometry, inspection = context.check(candidate.geometry)
        reasons = inspection["issues"]
        if not (candidate.availability_confirmed and candidate.no_existing_occupancy_confirmed and candidate.utilities_and_access_confirmed):
            reasons.append("Availability, occupancy, utilities and access require planner confirmation.")
        choices = []
        if not reasons:
            options = [("Reusable baseline", inputs.contingency_percent)]
            if inputs.larger_transit_percent:
                options.append(("Parallel capacity", inputs.contingency_percent + inputs.larger_transit_percent))
            for name, percent in options:
                capacity = Units(**{q: (count * (100 + percent) + 99) // 100 for q, count in compatible.model_dump().items()})
                result, reason = _massing(geometry, no_build, capacity, inputs.transit_unit_gross_m2,
                                          inputs.max_transit_floors, inputs.assumed_fsi, forward, inverse)
                if not result:
                    reasons.append(f"{name}: {reason}")
                    continue
                height, gfa, geometry_rows, _ = result
                shell = gfa * inputs.transit_inr_per_m2
                infra = round(geometry.area * inputs.infrastructure_inr_per_m2)
                choices.append(Configuration(
                    id=name, capacity=capacity, duration=inputs.site_build_periods, crews=1,
                    construction_inr=shell, geometry_validated=True, height_m=height, gross_floor_area_m2=gfa,
                    readiness=inputs.site_readiness_periods, overhead_inr=(shell + infra) * inputs.overhead_bps // 10_000,
                    land_inr=candidate.land_inr, infrastructure_inr=infra,
                ))
                envelopes[f"{identifier}/{name}"] = [{"geometry": geom, "footprint_m2": area, "height_m": height}
                                                       for geom, area in geometry_rows]
        distance = {key: round(block.representative_point().distance(geometry.representative_point()))
                    for key, block in geographic_blocks.items()}
        sites.append(Site(id=identifier, eligible=bool(choices), configurations=choices, distance_m=distance,
                          operating_inr_per_period=inputs.site_operating_inr_per_period,
                          disposition=candidate.disposition, disposition_inr=candidate.disposition_inr))
        site_status.append({"id": identifier, "name": candidate.name, "area_m2": round(geometry.area, 2),
                            "geometry": candidate.geometry, "reasons": reasons, "distance_m": distance})
    scenario = Scenario(
        capital_inr=inputs.capital_inr, crews=inputs.crews, horizon=inputs.horizon,
        period_months=inputs.period_months, move_in_periods=inputs.move_in_periods, return_periods=inputs.return_periods,
        relocation_inr_per_household=inputs.relocation_inr_per_household, blocks=blocks, sites=sites,
    )
    return {"scenario": scenario.model_dump(), "baseline_households": max_block, "compatible_baseline": compatible.model_dump(),
            "blocks": block_status, "sites": site_status, "envelopes": envelopes}
