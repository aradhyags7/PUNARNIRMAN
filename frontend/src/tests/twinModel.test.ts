import { describe, expect, it } from 'vitest';
import type { Plan } from '../workspace/model';
import { buildingProgress, planGeometry, type TwinCatalog } from '../workspace/twinModel';

const housing = { standard: 10, accessible: 2, livelihood: 1 };
const plan = {
  scenario_id: 'dharavi',
  schedule: [{ block_id: 'item', configuration_id: 'standard', start_period: 2, completion_period: 4 }],
  block_details: {
    item: { geometry_id: 'geo', rehab_capacity: housing, height_m: 16, gross_floor_area_m2: 1200, provenance_ref: 'demo' },
  },
} as unknown as Plan;

const catalog: TwinCatalog = {
  schema_version: '1.0', scenario_id: 'dharavi', existing: {},
  layouts: [{
    block_id: 'item', geometry_id: 'geo', configuration_id: 'standard', height_m: 16,
    target_gfa_m2: 1200, rehab_capacity: housing, provenance_ref: 'demo',
    validation: { status: 'validated', floors: 5, footprint_area_m2: 240, gross_floor_area_m2: 1200, gfa_difference_m2: 0, coverage_percent: 36 },
    features: [{
      type: 'Feature', id: 'model-1',
      geometry: { type: 'Polygon', coordinates: [[[72, 19], [72.001, 19], [72, 19.001], [72, 19]]] },
      properties: {
        building_id: 'model-1', block_id: 'item', geometry_id: 'geo', configuration_id: 'standard',
        height_m: 16, floors: 5, footprint_area_m2: 240, gross_floor_area_m2: 1200,
        building_use: 'rehabilitation', geometry_source: 'procedural_scenario_envelope',
        height_source: 'demo', is_conceptual: true,
      },
    }],
  }],
};

describe('verified-plan massing', () => {
  it('takes timing exclusively from the currently verified schedule', () => {
    expect(planGeometry(null, catalog).geometry.features).toEqual([]);
    const original = planGeometry(plan, catalog);
    expect(original.byBuilding.get('model-1')).toMatchObject({ start_period: 2, completion_period: 4 });
    const revised = planGeometry({ ...plan, schedule: [{ ...plan.schedule[0], start_period: 5, completion_period: 7 }] }, catalog);
    expect(revised.byBuilding.get('model-1')).toMatchObject({ start_period: 5, completion_period: 7 });
    expect(revised.geometry.features[0].geometry).toEqual(original.geometry.features[0].geometry);
  });

  it('reports incompatible and invalid layouts without displaying any envelope', () => {
    const unrelated = planGeometry({ ...plan, scenario_id: 'unrelated' }, catalog);
    expect(unrelated.geometry.features).toEqual([]);
    expect(unrelated.byBlock.get('geo')?.issue).toContain('matches');

    const corrupted = structuredClone(catalog);
    corrupted.layouts[0].features[0].geometry = { type: 'Point', coordinates: [72, 19] };
    const rejected = planGeometry(plan, corrupted);
    expect(rejected.geometry.features).toEqual([]);
    expect(rejected.byBlock.get('geo')?.issue).toContain('validated');
  });

  it('reconstructs previous visual progress without mutating the schedule', () => {
    expect([1, 2, 3, 4, 1].map((period) => buildingProgress(period, 2, 4))).toEqual([0, 0.12, 0.56, 1, 0]);
  });
});
