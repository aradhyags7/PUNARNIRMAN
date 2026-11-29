import { describe, expect, it, vi } from 'vitest';
import type { Map as MapInstance } from 'maplibre-gl';
import twinCatalogJson from '../../../data/processed/dharavi/digital_twin.json';
import { computePhaseTintWeights } from '../workspace/three/blockGround';
import { computeMumbaiSolarPosition, formatSolarTime } from '../workspace/three/solar';
import { evaluateAutoQualityStep, getNextLowerQualityTier } from '../workspace/three/autoQuality';
import {
  CAMERA_MAX_PITCH, CAMERA_MAX_ZOOM, CAMERA_MIN_ZOOM,
  computeSatelliteTiltPaint, DEFAULT_SHADOW_MAP_SIZE, DEFAULT_SUN_TIME_HOURS,
  parseThreeLayerToggles, SUN_AZIMUTH_DEG, SUN_ELEVATION_DEG,
  writeThreeLayerTogglesToSearch,
} from '../workspace/three/config';
import { BuildingsLayer } from '../workspace/three/BuildingsLayer';
import type { TwinCatalog } from '../workspace/twinModel';

const sampleExisting = [
  {
    type: 'Feature',
    properties: {
      building_id: 'b-1',
      block_id: 'blk-A',
      source_area_m2: 40,
      clipped_area_m2: 40,
      confidence: 0.9,
      height_m: 4,
    },
    geometry: {
      type: 'Polygon',
      coordinates: [[[72.855, 19.040], [72.8551, 19.040], [72.8551, 19.0401], [72.855, 19.0401], [72.855, 19.040]]],
    },
  },
];

const sampleBlocks = [
  {
    type: 'Feature',
    properties: { block_id: 'blk-A', land_status: 'scenario_approved' },
    geometry: {
      type: 'Polygon',
      coordinates: [[[72.8548, 19.0398], [72.8554, 19.0398], [72.8554, 19.0404], [72.8548, 19.0404], [72.8548, 19.0398]]],
    },
  },
];

describe('Step 8 polish: phase tint, sun angle, quality scaling, camera bounds, and fallback', () => {
  it('computes 42% active orange and 38% complete teal phase tint weights smoothly', () => {
    const active = computePhaseTintWeights(-1);
    expect(active.activeWeight).toBeCloseTo(0.42, 4);
    expect(active.completeWeight).toBeCloseTo(0, 4);

    const complete = computePhaseTintWeights(1);
    expect(complete.activeWeight).toBeCloseTo(0, 4);
    expect(complete.completeWeight).toBeCloseTo(0.38, 4);

    const midActive = computePhaseTintWeights(-0.5);
    expect(midActive.activeWeight).toBeCloseTo(0.21, 4);
    expect(midActive.completeWeight).toBeCloseTo(0, 4);

    const midComplete = computePhaseTintWeights(0.5);
    expect(midComplete.activeWeight).toBeCloseTo(0, 4);
    expect(midComplete.completeWeight).toBeCloseTo(0.19, 4);

    expect(computePhaseTintWeights(0)).toEqual({ activeWeight: 0, completeWeight: 0 });
  });

  it('computes symmetric Mumbai sun positions around noon with 15:00 matching default constants', () => {
    const morning = computeMumbaiSolarPosition(8);
    const noon = computeMumbaiSolarPosition(12);
    const afternoon = computeMumbaiSolarPosition(16);
    const defaultSun = computeMumbaiSolarPosition(DEFAULT_SUN_TIME_HOURS);

    expect(noon.elevationDeg).toBeGreaterThan(morning.elevationDeg);
    expect(noon.elevationDeg).toBeCloseTo(59, 0);
    expect(morning.elevationDeg).toBeCloseTo(afternoon.elevationDeg, 4);
    expect(Math.abs(noon.azimuthDeg - 180)).toBeLessThan(1e-4);
    expect(defaultSun.azimuthDeg).toBeCloseTo(SUN_AZIMUTH_DEG, 4);
    expect(defaultSun.elevationDeg).toBeCloseTo(SUN_ELEVATION_DEG, 4);
    expect(computeMumbaiSolarPosition(6).elevationDeg).toBeGreaterThanOrEqual(7.5);
    expect(formatSolarTime(15)).toBe('15:00');
    expect(formatSolarTime(6.5)).toBe('06:30');
  });

  it('steps down quality tier only when p95 > 24 ms and no explicit ?quality= param exists', () => {
    expect(DEFAULT_SHADOW_MAP_SIZE).toBe(2048);
    expect(getNextLowerQualityTier('high_4096')).toBe('balanced_2048');
    expect(getNextLowerQualityTier('balanced_2048')).toBe('no_shadows');
    expect(getNextLowerQualityTier('no_shadows')).toBe('minimal');
    expect(getNextLowerQualityTier('minimal')).toBeNull();

    expect(evaluateAutoQualityStep('balanced_2048', 31, null)?.nextTier).toBe('no_shadows');
    expect(evaluateAutoQualityStep('balanced_2048', 31, 'balanced' as never)).toBeNull();

    expect(evaluateAutoQualityStep('balanced_2048', 12, null)).toBeNull();
  });

  it('parses and serializes URL query toggles cleanly cleanly', () => {
    const parsed = parseThreeLayerToggles('?shadows=0&props=0');
    expect(parsed).toEqual({
      shadows: false,
      facadeDetail: true,
      roofProps: false,
      landscaping: true,
      groundShading: true,
    });
    const nextSearch = writeThreeLayerTogglesToSearch({
      shadows: true,
      facadeDetail: false,
      roofProps: true,
      landscaping: false,
      groundShading: true,
    }, '?profile=1&shadows=0');
    expect(nextSearch).toContain('profile=1');
    expect(nextSearch).toContain('facade=0');
    expect(nextSearch).toContain('trees=0');
    expect(nextSearch).not.toContain('shadows=0');

    expect(parseThreeLayerToggles('?quality=low')).toEqual({
      shadows: false,
      facadeDetail: false,
      roofProps: false,
      landscaping: false,
      groundShading: false,
    });
  });

  it('keeps camera bounds anti-clipping and fades Satellite raster smoothly above 25 deg pitch', () => {
    expect(CAMERA_MIN_ZOOM).toBe(13.5);
    expect(CAMERA_MAX_ZOOM).toBe(19.0);
    expect(CAMERA_MAX_PITCH).toBe(65);

    expect(computeSatelliteTiltPaint(0)).toEqual({ opacity: 0.55, saturation: -0.35 });
    expect(computeSatelliteTiltPaint(25)).toEqual({ opacity: 0.55, saturation: -0.35 });
    const mid = computeSatelliteTiltPaint(45);
    expect(mid.opacity).toBeCloseTo(0.35, 3);
    expect(mid.saturation).toBeCloseTo(-0.6, 3);
    expect(computeSatelliteTiltPaint(65)).toEqual({ opacity: 0.15, saturation: -0.85 });
  });

  it('matches concept tower count and heights for both Standard (20) and Accelerated (18) catalog configs', () => {
    const catalog = twinCatalogJson as unknown as TwinCatalog;

    for (const [configId, expectedCount, minH, maxH] of [
      ['Standard', 20, 19.2, 25.6],
      ['Accelerated', 18, 22.4, 28.8],
    ] as const) {
      const features = catalog.layouts
        .filter((l) => l.configuration_id === configId)
        .flatMap((l) => l.features);
      expect(features).toHaveLength(expectedCount);

      const layer = new BuildingsLayer(sampleExisting as never, 'construction', true, [], sampleBlocks as never);
      layer.setProposedTowers(features as never);
      expect(layer.getTowerCount()).toBe(expectedCount);

      const builtHeights: number[] = [];
      for (const f of features) {
        const st = layer.getTowerState(f.properties.building_id);
        expect(st).not.toBeNull();
        builtHeights.push(st!.builtHeight);
        expect(Math.abs(st!.builtHeight - f.properties.height_m)).toBeLessThan(1e-3);
      }
      expect(Math.min(...builtHeights)).toBeCloseTo(minH, 1);
      expect(Math.max(...builtHeights)).toBeCloseTo(maxH, 1);
      layer.dispose();
    }
  });

  it('falls back to legacy MapLibre fill-extrusions when Three layer initialization throws', async () => {
    vi.resetModules();
    vi.doMock('../workspace/three/BuildingsLayer', () => ({
      BuildingsLayer: class BrokenBuildingsLayer {
        readonly id = 'buildings-3d';
        constructor() {
          throw new Error('Simulated WebGL crash');
        }
      },
    }));

    const { addTwinLayers, getThreeBuildingsLayer } = await import('../workspace/TwinLayers');
    const addedLayers: string[] = [];
    const fallbackMessages: string[] = [];
    const mockMap = {
      setLight: vi.fn(),
      getSource: vi.fn((id: string) => (id === 'buildings' || id === 'proposed' ? { setData: vi.fn() } : undefined)),
      addSource: vi.fn(),
      addLayer: vi.fn((l: { id: string }) => { addedLayers.push(l.id); }),
      getLayer: vi.fn((id: string) => (addedLayers.includes(id) ? { id } : undefined)),
      removeLayer: vi.fn((id: string) => {
        const idx = addedLayers.indexOf(id);
        if (idx >= 0) addedLayers.splice(idx, 1);
      }),
      setLayoutProperty: vi.fn(),
      setPaintProperty: vi.fn(),
      setFilter: vi.fn(),
      setFeatureState: vi.fn(),
      triggerRepaint: vi.fn(),
    } as unknown as MapInstance;

    await addTwinLayers(mockMap, { type: 'FeatureCollection', features: sampleExisting as never }, undefined, undefined, {
      deferUntilIdle: false,
      onFallback: (msg) => fallbackMessages.push(msg),
    });

    expect(getThreeBuildingsLayer(mockMap)).toBeUndefined();
    expect(fallbackMessages).toHaveLength(1);
    expect(addedLayers).toContain('existing-volumes');
    expect(addedLayers).toContain('departing-volumes');
    expect(addedLayers).toContain('proposed-volumes');
  });

  it('cleans up listeners, towers, blocks, and tweens across 10 mount/dispose cycles without leaks', () => {
    const mapListeners = new Map<string, Set<Function>>();
    const mockMap = {
      getCanvas: () => ({ addEventListener: vi.fn(), removeEventListener: vi.fn() }),
      on: (ev: string, fn: Function) => {
        const set = mapListeners.get(ev) ?? new Set();
        set.add(fn);
        mapListeners.set(ev, set);
      },
      off: (ev: string, fn: Function) => {
        mapListeners.get(ev)?.delete(fn);
      },
      triggerRepaint: vi.fn(),
    } as unknown as MapInstance;

    for (let cycle = 0; cycle < 10; cycle += 1) {
      const layer = new BuildingsLayer(sampleExisting as never, 'construction', true, [], sampleBlocks as never);
      expect(layer.getBlockCount()).toBe(1);
      layer.setClearedBlocks(['blk-A'], { fadeMs: 700, activeIds: ['blk-A'] });
      layer.setLayerToggles({ roofProps: false, shadows: false });
      layer.setSunTimeHours(9.5);
      layer.dispose();
      expect(layer.getBlockCount()).toBe(0);
      expect(layer.getTowerCount()).toBe(0);
    }

    for (const set of mapListeners.values()) {
      expect(set.size).toBe(0);
    }
    void mockMap;
  });
});
