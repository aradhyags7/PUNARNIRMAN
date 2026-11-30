import type { FeatureCollection, MultiPolygon, Polygon } from 'geojson';

export type Boundary = Polygon | MultiPolygon;
export type Point = [number, number];
export const categories = ['standard', 'accessible', 'livelihood'] as const;
export type Units = Record<(typeof categories)[number], number>;
export const total = (units?: Units) => units ? units.standard + units.accessible + units.livelihood : 0;
export type Household = { counts: Units; evidence: 'survey_aggregate' | 'planner' | 'illustrative'; source: string; eligible: boolean };
export type Candidate = { name: string; geometry: Boundary; availability_confirmed: boolean;
  no_existing_occupancy_confirmed: boolean; utilities_and_access_confirmed: boolean; land_inr: number;
  disposition: 'retain' | 'repurpose' | 'decommission'; disposition_inr: number };
export interface SiteInspection {
  geometry: Boundary; area_m2: number; issues: string[]; mapped_overlap_m2: number; road_distance_m: number | null;
}

export interface Review {
  households: Record<string, Household>;
  sites: Candidate[];
  rate_source: string;
  capital_inr: number;
  crews: number;
  horizon: number;
  period_months: number;
  move_in_periods: number;
  return_periods: number;
  construction_inr_per_m2: number;
  transit_inr_per_m2: number;
  demolition_inr_per_m2: number;
  infrastructure_inr_per_m2: number;
  overhead_bps: number;
  relocation_inr_per_household: number;
  site_operating_inr_per_period: number;
  permanent_unit_gross_m2: number;
  transit_unit_gross_m2: number;
  max_permanent_floors: number;
  max_transit_floors: number;
  assumed_fsi: number;
  site_build_periods: number;
  site_readiness_periods: number;
  permanent_readiness_periods: number;
  contingency_percent: number;
  larger_transit_percent: number;
}
export interface Facts { area_m2: number; perimeter_m: number; bounds: [number, number, number, number]; metric_crs: string;
  existing_preview?: FeatureCollection<Boundary> | null }
export interface Assets {
  blocks: FeatureCollection<Boundary, { area_m2: number; building_ids: string[]; footprint_m2: number; area_near_mapped_road_m: number }>;
  layers: Record<string, FeatureCollection>;
  partition: { method: string; actual: number; road_divisions: number; excluded_area_m2: number };
  provenance: { warnings: string[]; records: Record<string, unknown>[] };
  coverage?: Boundary;
  satellite?: { url: string; coordinates: [Point, Point, Point, Point]; attribution: string; acquisition_datetime: string };
}
export type Configuration = { id: string; capacity: Units; duration: number; readiness: number; land_inr: number; construction_inr: number;
  infrastructure_inr: number; overhead_inr: number; demolition_inr: number; crews: number };
export interface Prepared {
  baseline_households: number;
  compatible_baseline: Units;
  blocks: { id: string; options: string[]; geometry_eligibility?: string }[];
  sites: { id: string; name: string; area_m2: number; geometry: Boundary; reasons: string[]; distance_m: Record<string, number> }[];
  envelopes: Record<string, { geometry: Boundary; height_m: number; footprint_m2: number }[]>;
  scenario: { capital_inr: number; crews: number; horizon: number; period_months: number;
    sites: { id: string; eligible: boolean; configurations: Configuration[] }[] };
}
export interface ProjectSummary { id: string; name: string; version: number }
export interface Project extends ProjectSummary { boundary: Boundary; facts: Facts; assets?: Assets; review?: Review; prepared?: Prepared }
export interface Job { id: string; state: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED'; stage: string; error?: string;
  result?: { status?: string; diagnostics?: string[]; plan_id?: string; verification?: { failures: string[] } } }
export interface Movement { block_id: string; site_id: string; households: Units; distance_m?: number }
export interface Period {
  period: number; original_households: Units; transit_households: Units; permanent_households: Units; transit_capacity: Units;
  moves?: never; relocations: Movement[]; returns: Movement[];
  transit_occupants: Record<string, Units>; active_blocks: string[]; completed_blocks: string[];
  facility_state: string; active_crews: number; opening_cash_inr: number; cash_inr: number; revenue_inr: number;
  expenditure: Record<string, number>;
}
export interface ReviewSummary { completion_period: number; total_expenditure_inr: number; minimum_cash_inr: number; peak_transit: number;
  household_months: number; accepted: boolean; realized_revenue_inr: number; pending_revenue_inr: number; crew_utilization_percent: number;
  weighted_relocation_metres?: number }
export interface Plan {
  id: string; project_id: string; project_version: number; parent_id?: string; strategy: string;
  solver: { status: string; solve_ms: number; bound: number; objective: number };
  schedule: { facility: { id: string; configuration: string; start: number; finish: number; operational: number };
    blocks: { id: string; configuration: string; start: number; finish: number; move_in: number; returned: number }[] };
  verification: ReviewSummary & { checks: Record<string, string>; failures: string[]; periods: Period[] };
  baseline?: { status: string; solve_ms: number; verification?: ReviewSummary };
}
