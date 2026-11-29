import { describe, expect, it, afterEach, vi } from 'vitest';
import type { Map as MapInstance } from 'maplibre-gl';
import { buildTowerGeometry, computeTowerRevealState, type ProposedTowerFeature } from '../workspace/three/towerGeometry';
import { BuildingsLayer } from '../workspace/three/BuildingsLayer';
import {
  LANDSCAPING_EDGE_MARGIN_M, LANDSCAPING_MAX_SHRUBS, LANDSCAPING_MAX_TREES,
  LANDSCAPING_TOWER_MARGIN_M, TOWER_FLOOR_HEIGHT_M,
} from '../workspace/three/config';
import {
  minEdgeDistanceMeters, pointInPolygon2D, type BuildingFeature,
} from '../workspace/three/buildingGeometry';
import { buildBlockGroundMeshes, type BlockFeature } from '../workspace/three/blockGround';
import { generateBlockLandscaping } from '../workspace/three/landscaping';
import { buildRoadRibbonsGeometry, type RoadFeature } from '../workspace/three/roadRibbons';
import type { SceneFrame } from '../workspace/TwinLayers';
import type { TwinPlan } from '../workspace/twinModel';

function rectEnvelope(lon: number, lat: number, dLon: number, dLat: number): number[][][] {
  return [[
    [lon, lat],
    [lon + dLon, lat],
    [lon + dLon, lat + dLat],
    [lon, lat + dLat],
    [lon, lat],
  ]];
}

const sampleExisting: BuildingFeature[] = [
  {
    geometry: { type: 'Polygon', coordinates: rectEnvelope(72.855, 19.040, 0.0001, 0.0001) },
    properties: { building_id: 'ex-1', block_id: 'blk-A', clipped_area_m2: 100 },
  },
];

const wideTowerFeature: ProposedTowerFeature = {
  geometry: { type: 'Polygon', coordinates: rectEnvelope(72.8552, 19.0402, 0.00018, 0.00014) }, // ~19 m x 15 m
  properties: {
    building_id: 'blk-A-Standard-01',
    block_id: 'blk-A',
    geometry_id: 'blk-A',
    configuration_id: 'Standard',
    height_m: 19.2,
    floors: 6,
    footprint_area_m2: 285,
    gross_floor_area_m2: 1710,
    is_conceptual: true,
    start_period: 1,
    completion_period: 3,
  },
};

const narrowSliverFeature: ProposedTowerFeature = {
  geometry: { type: 'Polygon', coordinates: rectEnvelope(72.8555, 19.0402, 0.000042, 0.00014) }, // ~4.4 m wide -> inset collapses
  properties: {
    building_id: 'blk-A-Narrow-02',
    block_id: 'blk-A',
    geometry_id: 'blk-A',
    configuration_id: 'Standard',
    height_m: 14.0, // deliberately non-multiple of 3.2 -> round(14/3.2)=4 -> built 12.8 m (-1.2 m)
    floors: 4,
    is_conceptual: true,
  },
};

describe('towerGeometry (Step 6)', () => {
  it('computes floor count, built height, height delta, setback, determinism, finite normals/UVs', () => {
    const centroid: [number, number] = [72.855, 19.040];
    const wideA = buildTowerGeometry(wideTowerFeature, centroid)!;
    const wideB = buildTowerGeometry(wideTowerFeature, centroid)!;

    expect(wideA).not.toBeNull();
    expect(wideA.floors).toBe(6);
    expect(wideA.builtHeight).toBeCloseTo(6 * TOWER_FLOOR_HEIGHT_M, 5);
    expect(wideA.heightDeltaM).toBeCloseTo(0, 5);
    expect(wideA.usedSetback).toBe(true);
    expect(wideA.skippedSetback).toBe(false);

    // Determinism check across geometry attribute buffers
    expect(wideA.solidGeometry.getAttribute('position').array).toEqual(wideB.solidGeometry.getAttribute('position').array);
    expect(wideA.solidGeometry.getAttribute('normal').array).toEqual(wideB.solidGeometry.getAttribute('normal').array);
    expect(wideA.solidGeometry.getAttribute('uv').array).toEqual(wideB.solidGeometry.getAttribute('uv').array);

    const pos = wideA.solidGeometry.getAttribute('position');
    const norm = wideA.solidGeometry.getAttribute('normal');
    const uv = wideA.solidGeometry.getAttribute('uv');
    let wallUvCount = 0;
    let nonWallSentinels = 0;
    for (let i = 0; i < pos.count; i += 1) {
      expect(Number.isFinite(pos.getX(i))).toBe(true);
      expect(Number.isFinite(pos.getY(i))).toBe(true);
      expect(Number.isFinite(pos.getZ(i))).toBe(true);
      const nx = norm.getX(i);
      const ny = norm.getY(i);
      const nz = norm.getZ(i);
      expect(Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)).toBe(true);
      expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 3);
      if (uv.getY(i) >= 0) wallUvCount += 1;
      else nonWallSentinels += 1;
    }
    expect(wallUvCount).toBeGreaterThan(0);
    expect(nonWallSentinels).toBeGreaterThan(0);

    // Setback collapse fallback & non-multiple configured height reporting
    const narrow = buildTowerGeometry(narrowSliverFeature, centroid)!;
    expect(narrow.floors).toBe(4);
    expect(narrow.builtHeight).toBeCloseTo(12.8, 5);
    expect(narrow.heightDeltaM).toBeCloseTo(-1.2, 5);
    expect(narrow.usedSetback).toBe(false);
    expect(narrow.skippedSetback).toBe(true);

    wideA.solidGeometry.dispose();
    wideA.podiumFrameGeometry.dispose();
    wideA.upperFrameGeometry.dispose();
    wideB.solidGeometry.dispose();
    wideB.podiumFrameGeometry.dispose();
    wideB.upperFrameGeometry.dispose();
    narrow.solidGeometry.dispose();
    narrow.podiumFrameGeometry.dispose();
    narrow.upperFrameGeometry.dispose();
  });

  it('maps reveal progress monotonically from pending (0) to active open-frame (0..1) to completed (1)', () => {
    const p0 = computeTowerRevealState(0, 6);
    expect(p0.visible).toBe(false);
    expect(p0.state).toBe('pending');
    expect(p0.revealHeight).toBe(0);

    const steps = [0.12, 0.25, 0.56, 0.85];
    let prevReveal = 0;
    for (const step of steps) {
      const s = computeTowerRevealState(step, 6);
      expect(s.visible).toBe(true);
      expect(s.state).toBe('active');
      expect(s.revealHeight).toBeGreaterThan(prevReveal);
      expect(s.activeFloorIndex).toBeGreaterThanOrEqual(0);
      expect(s.activeFloorIndex).toBeLessThan(6);
      prevReveal = s.revealHeight;
    }

    const done = computeTowerRevealState(1, 6);
    expect(done.visible).toBe(true);
    expect(done.state).toBe('completed');
    expect(done.revealHeight).toBeGreaterThan(6 * TOWER_FLOOR_HEIGHT_M);
    expect(done.activeFloorIndex).toBe(-1);
  });
});

describe('BuildingsLayer & TwinLayers concept towers (Step 6)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('drives pending/active/completed states, shadows, glazing modes, and quality=low in BuildingsLayer', () => {
    const layer = new BuildingsLayer(sampleExisting, 'massing', true);
    layer.setProposedTowers([wideTowerFeature]);
    expect(layer.getTowerCount()).toBe(1);
    expect(layer.isGlazingDetailActive()).toBe(false);

    // Pending
    layer.setProposedProgress(new Map([['blk-A-Standard-01', 0]]));
    expect(layer.getTowerState('blk-A-Standard-01')).toMatchObject({
      visible: false,
      castShadow: false,
      frameVisible: false,
      state: 'pending',
    });

    // Under construction -> shows solid partial floors + open orange top frame + shadow casting
    layer.setProposedProgress(new Map([['blk-A-Standard-01', 0.56]]));
    const active = layer.getTowerState('blk-A-Standard-01')!;
    expect(active.visible).toBe(true);
    expect(active.castShadow).toBe(true);
    expect(active.frameVisible).toBe(true);
    expect(active.state).toBe('active');

    // Completed -> full tower, no active frame
    layer.setProposedProgress(new Map([['blk-A-Standard-01', 1]]));
    expect(layer.getTowerState('blk-A-Standard-01')).toMatchObject({
      visible: true,
      castShadow: true,
      frameVisible: false,
      state: 'completed',
    });

    // Mode toggle enables/disables glazing shader
    layer.setMode('construction');
    expect(layer.isGlazingDetailActive()).toBe(true);
    layer.setMode('massing');
    expect(layer.isGlazingDetailActive()).toBe(false);
    layer.dispose();

    // quality=low disables glazing shader & tower shadows even in Construction
    const lowLayer = new BuildingsLayer(sampleExisting, 'construction', false);
    lowLayer.setProposedTowers([wideTowerFeature]);
    lowLayer.setProposedProgress(new Map([['blk-A-Standard-01', 1]]));
    expect(lowLayer.isGlazingDetailActive()).toBe(false);
    expect(lowLayer.getTowerState('blk-A-Standard-01')).toMatchObject({
      visible: true,
      castShadow: false,
      receiveShadow: false,
    });
    lowLayer.dispose();
  });

  it('wires USE_THREE_BUILDINGS=true via proposed-footprints while preserving USE_THREE_BUILDINGS=false proposed-volumes', async () => {
    // 1. Default flag-on (USE_THREE_BUILDINGS=true): adds proposed-footprints, omits proposed-volumes
    const { addTwinLayers, drawTwin, setTwinGeometry, getThreeBuildingsLayer } = await import('../workspace/TwinLayers');
    const addedOn: string[] = [];
    const mockMapOn = {
      setLight: vi.fn(),
      getSource: vi.fn((id: string) => (id === 'proposed' ? { setData: vi.fn() } : undefined)),
      addSource: vi.fn(),
      addLayer: vi.fn((layer: { id: string }) => { addedOn.push(layer.id); }),
      getLayer: vi.fn((id: string) => (addedOn.includes(id) || id === 'footprints' ? { id } : undefined)),
      setLayoutProperty: vi.fn(),
      setPaintProperty: vi.fn(),
      setFilter: vi.fn(),
      setFeatureState: vi.fn(),
      triggerRepaint: vi.fn(),
    } as unknown as MapInstance;

    await addTwinLayers(mockMapOn, { type: 'FeatureCollection', features: sampleExisting as never }, undefined, undefined, { deferUntilIdle: false });
    expect(addedOn).not.toContain('proposed-volumes');
    expect(addedOn).toContain('proposed-footprints');

    const twinPlan: TwinPlan = {
      geometry: { type: 'FeatureCollection', features: [wideTowerFeature as never] },
      byBuilding: new Map([['blk-A-Standard-01', wideTowerFeature.properties as never]]),
      byBlock: new Map(),
    };
    setTwinGeometry(mockMapOn, twinPlan);
    const layer = getThreeBuildingsLayer(mockMapOn)!;
    expect(layer.getTowerCount()).toBe(1);

    const baseFrame: SceneFrame = {
      plan: twinPlan,
      period: 0,
      phases: new Map([['blk-A', 'existing']]),
      mode: 'construction',
      selected: null,
      speed: 1,
      showBuildings: true,
      showActive: true,
      showComplete: true,
    };

    // Period 0 -> pending; Period 1 -> active; Period 3 -> completed
    drawTwin(mockMapOn, { ...baseFrame, period: 0 }, null, false)();
    expect(layer.getTowerState('blk-A-Standard-01')?.state).toBe('pending');
    drawTwin(mockMapOn, { ...baseFrame, period: 1, phases: new Map([['blk-A', 'active']]) }, null, false)();
    expect(layer.getTowerState('blk-A-Standard-01')?.state).toBe('active');
    drawTwin(mockMapOn, { ...baseFrame, period: 3, phases: new Map([['blk-A', 'complete']]) }, null, false)();
    expect(layer.getTowerState('blk-A-Standard-01')?.state).toBe('completed');
    layer.dispose();

    // 2. Flag-off (USE_THREE_BUILDINGS=false): preserves proposed-volumes + setFeatureState path
    vi.resetModules();
    vi.doMock('../workspace/three/config', async () => {
      const actual = await vi.importActual<typeof import('../workspace/three/config')>('../workspace/three/config');
      return { ...actual, USE_THREE_BUILDINGS: false };
    });
    const twinOff = await import('../workspace/TwinLayers');
    const addedOff: string[] = [];
    const featureStates: Array<[unknown, unknown]> = [];
    const mockMapOff = {
      setLight: vi.fn(),
      getSource: vi.fn((id: string) => (id === 'buildings' ? {} : undefined)),
      addSource: vi.fn(),
      addLayer: vi.fn((layer: { id: string }) => { addedOff.push(layer.id); }),
      getLayer: vi.fn((id: string) => (addedOff.includes(id) || id === 'footprints' ? { id } : undefined)),
      setLayoutProperty: vi.fn(),
      setPaintProperty: vi.fn(),
      setFilter: vi.fn(),
      setFeatureState: vi.fn((t: unknown, s: unknown) => { featureStates.push([t, s]); }),
    } as unknown as MapInstance;

    await twinOff.addTwinLayers(mockMapOff, { type: 'FeatureCollection', features: sampleExisting as never });
    expect(addedOff).toContain('proposed-volumes');
    expect(addedOff).not.toContain('proposed-footprints');
    twinOff.drawTwin(mockMapOff, { ...baseFrame, period: 3, phases: new Map([['blk-A', 'complete']]) }, null, false)();
    expect(featureStates.length).toBeGreaterThan(0);
  });
});

describe('Step 7: verticality regression, landscaping, road caps/fade, and cleared/uncovered ground', () => {
  it('verifies vertical wall edges have constant x/z across y (no tower shear or lean)', () => {
    const centroid: [number, number] = [72.855, 19.040];
    const tower = buildTowerGeometry(wideTowerFeature, centroid)!;
    const pos = tower.solidGeometry.getAttribute('position');
    const norm = tower.solidGeometry.getAttribute('normal');
    const uv = tower.solidGeometry.getAttribute('uv');
    const idx = tower.solidGeometry.getIndex()!;

    // Every curtain wall quad emits 2 triangles using (v0..v3) where vertical edges pair v0-v3 and v1-v2
    let checkedWallEdges = 0;
    for (let i = 0; i + 5 < idx.count; i += 6) {
      const i0 = idx.getX(i);
      const i1 = idx.getX(i + 1);
      const i2 = idx.getX(i + 2);
      const i3 = idx.getX(i + 5);
      // Only vertical curtain wall quads carry u >= 0 and horizontal normals (ny === 0)
      if (uv.getY(i0) >= 0 && Math.abs(norm.getY(i0)) < 1e-5 && Math.abs(pos.getY(i3) - pos.getY(i0)) > 0.5) {
        expect(Math.abs(pos.getX(i3) - pos.getX(i0))).toBeLessThan(1e-5);
        expect(Math.abs(pos.getZ(i3) - pos.getZ(i0))).toBeLessThan(1e-5);
        expect(Math.abs(pos.getX(i2) - pos.getX(i1))).toBeLessThan(1e-5);
        expect(Math.abs(pos.getZ(i2) - pos.getZ(i1))).toBeLessThan(1e-5);
        checkedWallEdges += 1;
      }
    }
    expect(checkedWallEdges).toBeGreaterThanOrEqual(8);

    tower.solidGeometry.dispose();
    tower.podiumFrameGeometry.dispose();
    tower.upperFrameGeometry.dispose();
  });

  it('deterministically places landscaping only inside cleared blocks outside tower margin and within caps', () => {
    const centroid: [number, number] = [72.855, 19.040];
    const blocks: BlockFeature[] = [
      {
        geometry: { type: 'Polygon', coordinates: rectEnvelope(72.8548, 19.0398, 0.0009, 0.0009) }, // ~95 m x 100 m cleared block
        properties: { block_id: 'blk-A' },
      },
      {
        geometry: { type: 'Polygon', coordinates: rectEnvelope(72.8562, 19.0398, 0.0009, 0.0009) }, // non-cleared block (no towers)
        properties: { block_id: 'blk-B' },
      },
    ];
    const builtGrounds = buildBlockGroundMeshes(blocks, centroid);
    const tower = buildTowerGeometry(wideTowerFeature, centroid)!;

    const targets = builtGrounds.map((bg) => ({
      blockId: bg.blockId,
      outerRing: bg.outerRing,
      holes: bg.holes,
      towerOuterRings: bg.blockId === 'blk-A' ? [tower.outerRing] : [],
    }));

    const planA = generateBlockLandscaping(targets);
    const planB = generateBlockLandscaping(targets);
    expect(planA.placements).toEqual(planB.placements);
    expect(planA.counts.tree).toBeGreaterThan(0);
    expect(planA.counts.shrub).toBeGreaterThan(0);
    expect(planA.counts.tree).toBeLessThanOrEqual(LANDSCAPING_MAX_TREES);
    expect(planA.counts.shrub).toBeLessThanOrEqual(LANDSCAPING_MAX_SHRUBS);
    expect(planA.byBlock.has('blk-B')).toBe(false);

    const blockA = builtGrounds.find((b) => b.blockId === 'blk-A')!;
    for (const p of planA.placements) {
      expect(p.blockId).toBe('blk-A');
      const py = -p.z;
      expect(pointInPolygon2D(p.x, py, blockA.outerRing, blockA.holes)).toBe(true);
      expect(minEdgeDistanceMeters(p.x, py, blockA.outerRing)).toBeGreaterThanOrEqual(LANDSCAPING_EDGE_MARGIN_M);
      expect(pointInPolygon2D(p.x, py, tower.outerRing)).toBe(false);
      expect(minEdgeDistanceMeters(p.x, py, tower.outerRing)).toBeGreaterThanOrEqual(LANDSCAPING_TOWER_MARGIN_M);
    }

    for (const bg of builtGrounds) {
      bg.clearedGeometry.dispose();
      bg.uncoveredGeometry.dispose();
    }
    tower.solidGeometry.dispose();
    tower.podiumFrameGeometry.dispose();
    tower.upperFrameGeometry.dispose();
  });

  it('builds finite rounded road caps with ~3 m free-end fade and no spikes', () => {
    const centroid: [number, number] = [72.855, 19.040];
    const roads: RoadFeature[] = [
      {
        geometry: {
          type: 'LineString',
          coordinates: [[72.8548, 19.040], [72.8552, 19.040], [72.8556, 19.0401]],
        },
        properties: { highway: 'residential' },
      },
      {
        geometry: {
          type: 'LineString',
          coordinates: [[72.8552, 19.040], [72.8552, 19.0405]], // T-junction at midpoint -> one junction end, one free end
        },
        properties: { highway: 'footway' },
      },
    ];

    const res = buildRoadRibbonsGeometry(roads, centroid);
    expect(res.triangleCount).toBeGreaterThan(20);
    expect(res.freeEndCount).toBe(3);
    expect(res.junctionEndCount).toBe(1);

    const pos = res.geometry.getAttribute('position');
    const col = res.geometry.getAttribute('color');
    expect(col.itemSize).toBe(4);

    let hasTransparentFade = false;
    let hasOpaqueCore = false;
    for (let i = 0; i < pos.count; i += 1) {
      expect(Number.isFinite(pos.getX(i))).toBe(true);
      expect(Number.isFinite(pos.getY(i))).toBe(true);
      expect(Number.isFinite(pos.getZ(i))).toBe(true);
      expect(Math.abs(pos.getX(i))).toBeLessThan(200);
      expect(Math.abs(pos.getZ(i))).toBeLessThan(200);
      const a = col.getW(i);
      if (a < 0.05) hasTransparentFade = true;
      if (a > 0.95) hasOpaqueCore = true;
    }
    expect(hasTransparentFade).toBe(true);
    expect(hasOpaqueCore).toBe(true);
    res.geometry.dispose();
  });

  it('toggles cleared ground & landscaping cleanly on cleared-block changes and disables detail under quality=low', () => {
    const blocks: BlockFeature[] = [
      { geometry: { type: 'Polygon', coordinates: rectEnvelope(72.8548, 19.0398, 0.0009, 0.0009) }, properties: { block_id: 'blk-A' } },
      { geometry: { type: 'Polygon', coordinates: rectEnvelope(72.8562, 19.0398, 0.0009, 0.0009) }, properties: { block_id: 'blk-B' } },
    ];

    const layer = new BuildingsLayer(sampleExisting, 'construction', true, [], blocks);
    layer.setProposedTowers([wideTowerFeature]);
    expect(layer.getLandscapeCounts().tree).toBeGreaterThan(0);
    expect(layer.isBlockClearedGroundVisible('blk-A')).toBe(false);
    expect(layer.isBlockLandscapeVisible('blk-A')).toBe(false);
    expect(layer.isBlockUncoveredGroundVisible('blk-A')).toBe(true);
    expect(layer.isClearedGroundDetailActive()).toBe(true);

    // Clear blk-A -> shows cleared ground & landscaping, hides uncovered ground for blk-A only
    layer.setClearedBlocks(['blk-A']);
    expect(layer.isBlockClearedGroundVisible('blk-A')).toBe(true);
    expect(layer.isBlockLandscapeVisible('blk-A')).toBe(true);
    expect(layer.isBlockUncoveredGroundVisible('blk-A')).toBe(false);
    expect(layer.isBlockClearedGroundVisible('blk-B')).toBe(false);
    expect(layer.isBlockLandscapeVisible('blk-B')).toBe(false);

    // Active construction shows sand pad without finished trees
    layer.setClearedBlocks(['blk-A'], { activeIds: ['blk-A'] });
    expect(layer.isBlockClearedGroundVisible('blk-A')).toBe(true);
    expect(layer.isBlockLandscapeVisible('blk-A')).toBe(false);

    // Un-clearing blk-A removes cleared ground detail & landscaping
    layer.setClearedBlocks([]);
    expect(layer.isBlockClearedGroundVisible('blk-A')).toBe(false);
    expect(layer.isBlockLandscapeVisible('blk-A')).toBe(false);
    expect(layer.isBlockUncoveredGroundVisible('blk-A')).toBe(true);
    layer.dispose();

    // quality=low disables landscaping instances & cleared-ground shader detail
    const low = new BuildingsLayer(sampleExisting, 'construction', false, [], blocks);
    low.setProposedTowers([wideTowerFeature]);
    low.setClearedBlocks(['blk-A']);
    expect(low.getLandscapeCounts()).toEqual({ tree: 0, shrub: 0 });
    expect(low.isBlockLandscapeVisible('blk-A')).toBe(false);
    expect(low.isClearedGroundDetailActive()).toBe(false);
    low.dispose();
  });
});
