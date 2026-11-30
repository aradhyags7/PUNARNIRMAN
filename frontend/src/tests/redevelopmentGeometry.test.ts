import { describe, expect, it } from 'vitest';
import { architecturalGeometry, previewOptions } from '../redevelopment/modelGeometry';
import type { Boundary, Prepared } from '../redevelopment/contracts';

describe('redevelopment building geometry', () => {
  it('keeps the façade inside the approved footprint and below the roof', () => {
    const origin = [72.8, 19.0];
    const envelope: Boundary = { type: 'Polygon', coordinates: [[origin, [72.8002, 19.0],
      [72.8002, 19.0002], [72.8, 19.0002], origin]] };
    const { body, facade } = architecturalGeometry(envelope, 12.8);
    expect(body).not.toBe(envelope);
    expect(facade).toHaveLength(4);
    for (const floor of facade) {
      expect(floor.base).toBeLessThan(floor.height);
      expect(floor.height).toBeLessThan(12.8);
      for (const [x, y] of floor.geometry.coordinates.flat(2)) {
        expect(x).toBeGreaterThan(72.8);
        expect(x).toBeLessThan(72.8002);
        expect(y).toBeGreaterThan(19.0);
        expect(y).toBeLessThan(19.0002);
      }
    }
  });

  it('retains validated irregular footprints', () => {
    const envelope: Boundary = { type: 'Polygon', coordinates: [[[72.8, 19.0], [72.8002, 19.0],
      [72.8001, 19.0002], [72.8, 19.0]]] };
    expect(architecturalGeometry(envelope, 12.8)).toEqual({ body: envelope, facade: [] });
  });

  it('places exactly one eligible transit option in the unscheduled concept', () => {
    const prepared = { blocks: [{ id: 'B01', options: ['Standard'] }, { id: 'B02', options: [] }], scenario: { sites: [
      { id: 'T01', eligible: false, configurations: [] }, { id: 'T02', eligible: true, configurations: [{ id: 'Reusable' }] },
      { id: 'T03', eligible: true, configurations: [{ id: 'Larger' }] },
    ] } } as Prepared;
    expect(previewOptions(prepared, 'T01').map(row => row.id)).toEqual(['B01', 'T02']);
    expect(previewOptions(prepared, 'T03').map(row => row.id)).toEqual(['B01', 'T03']);
  });
});
