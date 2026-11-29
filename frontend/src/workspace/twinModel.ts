import { isValidGeometry, type GeoJsonFeatureCollection } from '../components/spatial/spatialData';
import type { Housing, Plan } from './model';

export const sceneModes = { satellite: 'Satellite', massing: 'Massing', construction: 'Construction' } as const;
export type SceneMode = keyof typeof sceneModes;
export type SceneView = 'before' | 'phase' | 'final';
type Feature = GeoJsonFeatureCollection['features'][number];

export interface ExistingMassing {
  block_id: string | null;
  height_m: number;
  height_source: string;
}

interface EnvelopeProperties {
  building_id: string;
  block_id: string;
  geometry_id: string;
  configuration_id: string;
  height_m: number;
  floors: number;
  footprint_area_m2: number;
  gross_floor_area_m2: number;
  building_use: 'rehabilitation';
  geometry_source: 'procedural_scenario_envelope';
  height_source: string;
  is_conceptual: true;
}

interface ProposedBuilding extends EnvelopeProperties {
  start_period: number;
  completion_period: number;
}

type Validation = {
  status: 'validated';
  floors: number;
  footprint_area_m2: number;
  gross_floor_area_m2: number;
  gfa_difference_m2: number;
  coverage_percent: number;
} | { status: 'unavailable'; reason: string };

interface Layout {
  block_id: string;
  geometry_id: string | null;
  configuration_id: string;
  height_m: number | null;
  target_gfa_m2: number | null;
  rehab_capacity: Housing;
  provenance_ref: string;
  validation: Validation;
  features: (Omit<Feature, 'properties'> & { properties: EnvelopeProperties })[];
}

export interface TwinCatalog {
  schema_version: '1.0';
  scenario_id: string;
  existing: Record<string, ExistingMassing>;
  layouts: Layout[];
}

export interface TwinPlan {
  geometry: GeoJsonFeatureCollection;
  byBuilding: ReadonlyMap<string, ProposedBuilding>;
  byBlock: ReadonlyMap<string, { layout?: Layout; issue?: string }>;
}

export const emptyGeometry: GeoJsonFeatureCollection = { type: 'FeatureCollection', features: [] };

export async function loadTwinCatalog(signal: AbortSignal): Promise<TwinCatalog | null> {
  try {
    const response = await fetch('/data/processed/dharavi/digital_twin.json', { signal });
    if (!response.ok) return null;
    const catalog = await response.json() as TwinCatalog;
    return catalog?.schema_version === '1.0' && Array.isArray(catalog.layouts) && catalog.existing ? catalog : null;
  } catch {
    return null;
  }
}

export function planGeometry(plan: Plan | null, catalog: TwinCatalog | null): TwinPlan {
  const byBlock = new Map<string, { layout?: Layout; issue?: string }>();
  const byBuilding = new Map<string, ProposedBuilding>();
  const geometry: GeoJsonFeatureCollection = { type: 'FeatureCollection', features: [] };
  if (!plan) return { geometry, byBuilding, byBlock };

  const compatibleScenario = !!catalog && (
    catalog.scenario_id === plan.scenario_id || plan.scenario_id.startsWith('DHARAVI_')
  );
  for (const item of plan.schedule) {
    const details = plan.block_details?.[item.block_id];
    if (!details?.geometry_id) continue;
    const layout = compatibleScenario ? catalog.layouts.find((candidate) =>
      candidate.block_id === item.block_id && candidate.configuration_id === item.configuration_id
      && candidate.geometry_id === details.geometry_id) : undefined;
    if (!layout || details.height_m !== layout.height_m || details.gross_floor_area_m2 !== layout.target_gfa_m2
        || !layout.rehab_capacity
        || layout.rehab_capacity.standard !== details.rehab_capacity.standard
        || layout.rehab_capacity.accessible !== details.rehab_capacity.accessible
        || layout.rehab_capacity.livelihood !== details.rehab_capacity.livelihood) {
      byBlock.set(details.geometry_id, { issue: 'No validated geometry matches this verified configuration.' });
      continue;
    }
    if (layout.validation?.status !== 'validated') {
      byBlock.set(details.geometry_id, { layout, issue: layout.validation?.reason ?? 'Layout validation is unavailable.' });
      continue;
    }
    const ids = new Set<string>();
    const invalid = !Array.isArray(layout.features) || !layout.features.length || layout.features.some(({ properties: feature, geometry: shape }) => {
      const geometryType = (shape as { type?: string } | undefined)?.type;
      if (!feature || typeof feature.building_id !== 'string' || ids.has(feature.building_id) || byBuilding.has(feature.building_id)
          || feature.geometry_id !== layout.geometry_id || feature.block_id !== layout.block_id
          || feature.configuration_id !== layout.configuration_id || feature.height_m !== details.height_m
          || !Number.isInteger(feature.floors) || feature.floors <= 0
          || !Number.isFinite(feature.footprint_area_m2) || feature.footprint_area_m2 <= 0
          || !Number.isFinite(feature.gross_floor_area_m2) || feature.gross_floor_area_m2 <= 0
          || !feature.is_conceptual || (geometryType !== 'Polygon' && geometryType !== 'MultiPolygon')
          || !isValidGeometry(shape)) return true;
      ids.add(feature.building_id);
      return false;
    });
    if (invalid) {
      byBlock.set(details.geometry_id, { issue: 'The published geometry could not be validated for display.' });
      continue;
    }
    byBlock.set(details.geometry_id, { layout });
    for (const feature of layout.features) {
      const props = { ...feature.properties, start_period: item.start_period, completion_period: item.completion_period };
      byBuilding.set(props.building_id, props);
      geometry.features.push({ ...feature, properties: props });
    }
  }
  return { geometry, byBuilding, byBlock };
}

/** Use only verified period boundaries. Positions before zero are the intact neighbourhood. */
export function buildingProgress(period: number, start: number, completion: number): number {
  if (period < start) return 0;
  return Math.min(1, 0.12 + 0.88 * (period - start) / Math.max(1, completion - start));
}
