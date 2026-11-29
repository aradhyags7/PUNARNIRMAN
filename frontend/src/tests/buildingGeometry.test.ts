import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Map as MapInstance } from 'maplibre-gl';
import type { BuildingFeature } from '../workspace/three/buildingGeometry';
import {
  applyGeometryColorPalette,
  buildBuildingGeometries,
  buildMergedBuildingGeometry,
  evaluateRoofHeightAt,
  FLAT_ROOF_WEIGHTS,
  minEdgeDistanceMeters,
  PITCHED_ROOF_WEIGHTS,
  pointInPolygon2D,
  PROCEDURAL_BUILDING_ASSUMPTIONS,
} from '../workspace/three/buildingGeometry';
import {
  BuildingsLayer,
  computeShadowFrustum,
  computeSunDirection,
} from '../workspace/three/BuildingsLayer';
import {
  isLowQualityRequested,
  PROCEDURAL_DETAIL_ASSUMPTIONS,
  PROP_MIN_INSET_M,
} from '../workspace/three/config';
import { bakeGroundAoMap } from '../workspace/three/groundAo';
import { buildRoadRibbonsGeometry, resolveRoadWidthMeters, ROAD_WIDTHS_M } from '../workspace/three/roadRibbons';
import { generateRoofProps, generateRoofPropsFromFeatures } from '../workspace/three/roofProps';
import type { SceneFrame } from '../workspace/TwinLayers';
import type { TwinPlan } from '../workspace/twinModel';

function squarePolygon(lon0: number, lat0: number, sizeDeg: number): [number, number][] {
  return [
    [lon0, lat0],
    [lon0 + sizeDeg, lat0],
    [lon0 + sizeDeg, lat0 + sizeDeg],
    [lon0, lat0 + sizeDeg],
    [lon0, lat0],
  ];
}

function lShapePolygon(lon0: number, lat0: number, sizeDeg: number): [number, number][] {
  const arm = sizeDeg * 0.25;
  return [
    [lon0, lat0],
    [lon0 + sizeDeg, lat0],
    [lon0 + sizeDeg, lat0 + arm],
    [lon0 + arm, lat0 + arm],
    [lon0 + arm, lat0 + sizeDeg],
    [lon0, lat0 + sizeDeg],
    [lon0, lat0],
  ];
}

function assertBufferIntegrity(geometry: ReturnType<typeof buildMergedBuildingGeometry>): void {
  const pos = geometry.getAttribute('position').array;
  const norm = geometry.getAttribute('normal').array;
  const col = geometry.getAttribute('color').array;
  const idx = geometry.getIndex()!.array;

  for (const arr of [pos, norm, col, idx]) {
    for (let i = 0; i < arr.length; i += 1) {
      expect(Number.isNaN(arr[i])).toBe(false);
      expect(Number.isFinite(arr[i])).toBe(true);
    }
  }

  for (let i = 1; i < pos.length; i += 3) {
    expect(pos[i]).toBeGreaterThanOrEqual(0);
  }

  for (let i = 0; i < norm.length; i += 3) {
    const len = Math.hypot(norm[i], norm[i + 1], norm[i + 2]);
    expect(Math.abs(len - 1)).toBeLessThan(1e-3);
  }
}

function getTriangleCount(geometry: ReturnType<typeof buildMergedBuildingGeometry>): number {
  const index = geometry.getIndex();
  return index ? index.count / 3 : geometry.getAttribute('position').count / 3;
}

function meanRoofColor(feature: BuildingFeature, centroid: [number, number]): [number, number, number] {
  const geom = buildMergedBuildingGeometry([feature], centroid, true);
  const norm = geom.getAttribute('normal').array;
  const col = geom.getAttribute('color').array;
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let i = 0; i < norm.length / 3; i += 1) {
    if (norm[i * 3 + 1] > 0.3) {
      r += col[i * 3];
      g += col[i * 3 + 1];
      b += col[i * 3 + 2];
      n += 1;
    }
  }
  return n > 0 ? [r / n, g / n, b / n] : [0, 0, 0];
}

function colorDist(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

const sampleFeatures: BuildingFeature[] = [
  {
    geometry: { type: 'Polygon', coordinates: [squarePolygon(72.855, 19.041, 0.00008)] },
    properties: { building_id: 'bldg-alpha', block_id: 'block-1', height_m: 4.0, clipped_area_m2: 72 },
  },
  {
    geometry: { type: 'Polygon', coordinates: [squarePolygon(72.8553, 19.041, 0.00008)] },
    properties: { building_id: 'bldg-beta', block_id: 'block-1', height_m: 4.0, clipped_area_m2: 68 },
  },
  {
    geometry: { type: 'Polygon', coordinates: [squarePolygon(72.8556, 19.041, 0.00006)] },
    properties: { building_id: 'bldg-gamma', block_id: 'block-2', height_m: 4.0, clipped_area_m2: 38 },
  },
];

describe('buildingGeometry Step 2 & Step 3', () => {
  it('documents procedural assumptions via exported constant and avoids mutating input height_m', () => {
    expect(PROCEDURAL_BUILDING_ASSUMPTIONS.toLowerCase()).toContain('procedural');
    buildBuildingGeometries(sampleFeatures);
    for (const feature of sampleFeatures) {
      expect(feature.properties?.height_m).toBe(4.0);
    }
  });

  it('is deterministic for identical input and changes output when building_id changes', () => {
    const first = buildMergedBuildingGeometry(sampleFeatures, undefined, true);
    const second = buildMergedBuildingGeometry(sampleFeatures, undefined, true);

    expect(Array.from(first.getAttribute('position').array)).toEqual(
      Array.from(second.getAttribute('position').array),
    );
    expect(Array.from(first.getAttribute('normal').array)).toEqual(
      Array.from(second.getAttribute('normal').array),
    );
    expect(Array.from(first.getAttribute('color').array)).toEqual(
      Array.from(second.getAttribute('color').array),
    );
    expect(Array.from(first.getIndex()!.array)).toEqual(Array.from(second.getIndex()!.array));

    const alt = buildMergedBuildingGeometry(
      sampleFeatures.map((f, idx) =>
        idx === 0 ? { ...f, properties: { ...f.properties, building_id: 'bldg-alpha-changed' } } : f),
      undefined,
      true,
    );
    expect(Array.from(alt.getAttribute('color').array)).not.toEqual(
      Array.from(first.getAttribute('color').array),
    );
  });

  it('assigns pitched roofs to small rectangles, flat+parapet to L-shapes and holes, with valid geometry and baked AO', () => {
    const rectBuilt = buildBuildingGeometries([sampleFeatures[0]]);
    expect(rectBuilt.stats.roofTypes.gable + rectBuilt.stats.roofTypes.mono).toBe(1);
    expect(rectBuilt.stats.roofTypes.flatParapet).toBe(0);
    expect(rectBuilt.stats.roofTriangles).toBeGreaterThan(0);
    expect(rectBuilt.stats.wallTriangles).toBeGreaterThan(0);

    const rectGeom = rectBuilt.blocks.get('block-1')!;
    assertBufferIntegrity(rectGeom);

    const neutralCols = rectGeom.getAttribute('color').array;
    for (let i = 0; i < neutralCols.length; i += 3) {
      expect(Math.abs(neutralCols[i] - neutralCols[i + 1])).toBeLessThan(1e-5);
      expect(Math.abs(neutralCols[i + 1] - neutralCols[i + 2])).toBeLessThan(1e-5);
    }

    const pos = rectGeom.getAttribute('position').array;
    const norm = rectGeom.getAttribute('normal').array;
    let groundSum = 0;
    let groundCount = 0;
    let upperWallSum = 0;
    let upperWallCount = 0;
    for (let v = 0; v < pos.length / 3; v += 1) {
      const y = pos[v * 3 + 1];
      const ny = norm[v * 3 + 1];
      if (Math.abs(ny) < 1e-4) {
        const lum = neutralCols[v * 3];
        if (y === 0) {
          groundSum += lum;
          groundCount += 1;
        } else {
          upperWallSum += lum;
          upperWallCount += 1;
        }
      }
    }
    expect(groundCount).toBeGreaterThan(0);
    expect(upperWallCount).toBeGreaterThan(0);
    expect(groundSum / groundCount).toBeLessThan((upperWallSum / upperWallCount) * 0.78);

    applyGeometryColorPalette(rectGeom, true);
    const paletteCols = rectGeom.getAttribute('color').array;
    let hasChroma = false;
    for (let i = 0; i < paletteCols.length; i += 3) {
      if (Math.abs(paletteCols[i] - paletteCols[i + 1]) > 1e-3 || Math.abs(paletteCols[i + 1] - paletteCols[i + 2]) > 1e-3) {
        hasChroma = true;
        break;
      }
    }
    expect(hasChroma).toBe(true);

    const lShape: BuildingFeature = {
      geometry: { type: 'Polygon', coordinates: [lShapePolygon(72.855, 19.041, 0.00018)] },
      properties: { building_id: 'bldg-lshape', block_id: 'block-1', height_m: 4.0 },
    };
    const lBuilt = buildBuildingGeometries([lShape]);
    expect(lBuilt.stats.roofTypes.flatParapet).toBe(1);
    expect(lBuilt.stats.roofTriangles).toBeGreaterThan(0);
    assertBufferIntegrity(lBuilt.blocks.get('block-1')!);

    const withHole: BuildingFeature = {
      geometry: {
        type: 'Polygon',
        coordinates: [
          squarePolygon(72.855, 19.041, 0.0004),
          squarePolygon(72.8551, 19.0411, 0.0001).reverse(),
        ],
      },
      properties: { building_id: 'bldg-hole', block_id: 'block-1', height_m: 4.0 },
    };
    const holeBuilt = buildBuildingGeometries([withHole]);
    expect(holeBuilt.stats.roofTypes.flatParapet).toBe(1);
    expect(holeBuilt.stats.roofTriangles).toBeGreaterThan(0);
    assertBufferIntegrity(holeBuilt.blocks.get('block-1')!);

    const multi: BuildingFeature = {
      geometry: {
        type: 'MultiPolygon',
        coordinates: [
          [squarePolygon(72.855, 19.041, 0.00008)],
          [squarePolygon(72.8555, 19.0415, 0.00008)],
        ],
      },
      properties: { building_id: 'bldg-multi', block_id: 'block-2', height_m: 4.0 },
    };
    const multiGeom = buildMergedBuildingGeometry([multi]);
    expect(multiGeom.getAttribute('position').count).toBeGreaterThan(20);
    expect(getTriangleCount(multiGeom)).toBeGreaterThan(10);
    assertBufferIntegrity(multiGeom);
  });

  it('keeps pitched roof heights bounded for buildings 350 m from centroid (OBB offset regression)', () => {
    const distant: BuildingFeature[] = Array.from({ length: 12 }, (_, idx) => ({
      geometry: { type: 'Polygon', coordinates: [squarePolygon(72.8585 + idx * 0.0001, 19.0445, 0.00007)] },
      properties: { building_id: `distant-${idx}`, block_id: 'block-far', height_m: 4.0, clipped_area_m2: 55 },
    }));
    const distantBuilt = buildBuildingGeometries(distant, [72.855, 19.041]);
    const farPos = distantBuilt.blocks.get('block-far')!.getAttribute('position').array;
    let farMaxY = 0;
    for (let i = 1; i < farPos.length; i += 3) {
      if (farPos[i] > farMaxY) farMaxY = farPos[i];
    }
    expect(farMaxY).toBeGreaterThan(2.0);
    expect(farMaxY).toBeLessThanOrEqual(14.0);
  });

  it('produces deterministic spatially coherent roof palettes where neighbors are closer in color than distant pairs', () => {
    const centroid: [number, number] = [72.855, 19.041];
    const neighborPairs: Array<[BuildingFeature, BuildingFeature]> = [];
    const spreadBuildings: BuildingFeature[] = [];

    for (let i = 0; i < 30; i += 1) {
      const baseLon = 72.852 + (i % 6) * 0.0012;
      const baseLat = 19.038 + Math.floor(i / 6) * 0.0012;
      const a: BuildingFeature = {
        geometry: { type: 'Polygon', coordinates: [squarePolygon(baseLon, baseLat, 0.00006)] },
        properties: { building_id: `coh-a-${i}`, block_id: 'b1', clipped_area_m2: 40 },
      };
      const b: BuildingFeature = {
        geometry: { type: 'Polygon', coordinates: [squarePolygon(baseLon + 0.00008, baseLat, 0.00006)] },
        properties: { building_id: `coh-b-${i}`, block_id: 'b1', clipped_area_m2: 40 },
      };
      neighborPairs.push([a, b]);
      spreadBuildings.push(a);
    }

    const neighborDists = neighborPairs.map(([a, b]) =>
      colorDist(meanRoofColor(a, centroid), meanRoofColor(b, centroid)));
    const avgNeighborDist = neighborDists.reduce((s, d) => s + d, 0) / neighborDists.length;

    const distantDists: number[] = [];
    for (let i = 0; i < 15; i += 1) {
      const cA = meanRoofColor(spreadBuildings[i], centroid);
      const cB = meanRoofColor(spreadBuildings[i + 15], centroid);
      distantDists.push(colorDist(cA, cB));
    }
    const avgDistantDist = distantDists.reduce((s, d) => s + d, 0) / distantDists.length;

    expect(avgNeighborDist).toBeLessThan(avgDistantDist);
  });

  it('partitions every building into exactly one block mesh with matching total triangle count', () => {
    const partitioned = buildBuildingGeometries(sampleFeatures);
    const unpartitioned = buildMergedBuildingGeometry(sampleFeatures);

    expect(partitioned.blocks.size).toBe(2);
    expect(partitioned.buildingCount).toBe(sampleFeatures.length);
    const storeySum =
      partitioned.stats.storeys[1] + partitioned.stats.storeys[2] + partitioned.stats.storeys[3];
    expect(storeySum).toBe(sampleFeatures.length);

    let blockTriangleSum = 0;
    for (const geom of partitioned.blocks.values()) {
      blockTriangleSum += getTriangleCount(geom);
    }

    expect(partitioned.totalTriangles).toBe(getTriangleCount(unpartitioned));
    expect(blockTriangleSum).toBe(getTriangleCount(unpartitioned));
  });

  it('orders pitched and flat roof palette weights cleanly with sum 100', () => {
    const pitchedSum = PITCHED_ROOF_WEIGHTS.reduce((s, item) => s + item.weight, 0);
    const flatSum = FLAT_ROOF_WEIGHTS.reduce((s, item) => s + item.weight, 0);
    expect(pitchedSum).toBe(100);
    expect(flatSum).toBe(100);

    const byKind = new Map(PITCHED_ROOF_WEIGHTS.map((item) => [item.value, item.weight]));
    expect(byKind.get('corrugatedGrey')!).toBeGreaterThan(byKind.get('concreteGrey')!);
    expect(byKind.get('concreteGrey')!).toBeGreaterThan(byKind.get('rustedIron')!);
    expect(byKind.get('rustedIron')!).toBeGreaterThan(byKind.get('terracotta')!);
    expect(byKind.get('terracotta')!).toBeGreaterThan(byKind.get('blueTarp')!);
    expect(byKind.get('blueTarp')!).toBeGreaterThan(byKind.get('greenTarp')!);
  });
});

describe('groundAo and roadRibbons Step 4', () => {
  it('bakes symmetric bounded contact AO for a square footprint and zeros when empty or cleared', () => {
    const centroid: [number, number] = [72.855, 19.041];
    // Centered symmetric square ~10x10 m around centroid
    const delta = 0.000045;
    const squareFeature: BuildingFeature = {
      geometry: {
        type: 'Polygon',
        coordinates: [[
          [centroid[0] - delta, centroid[1] - delta],
          [centroid[0] + delta, centroid[1] - delta],
          [centroid[0] + delta, centroid[1] + delta],
          [centroid[0] - delta, centroid[1] + delta],
          [centroid[0] - delta, centroid[1] - delta],
        ]],
      },
      properties: { building_id: 'sq-ao', block_id: 'b-ao' },
    };
    const bounds = { minX: -12, maxX: 12, minZ: -12, maxZ: 12, maxY: 4 };
    const baked = bakeGroundAoMap([squareFeature], centroid, bounds, { radiusM: 4.0, strength: 0.5 });

    const { width, height } = baked.spec;
    let maxVal = 0;
    for (let i = 0; i < baked.mask.length; i += 1) {
      const v = baked.mask[i];
      expect(Number.isNaN(v)).toBe(false);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
      if (v > maxVal) maxVal = v;
    }
    expect(maxVal).toBeGreaterThan(0.7);

    // Check left-right and top-bottom symmetry around center
    for (let r = 0; r < height; r += 1) {
      for (let c = 0; c < width; c += 1) {
        const val = baked.mask[r * width + c];
        const mirrorX = baked.mask[r * width + (width - 1 - c)];
        const mirrorZ = baked.mask[(height - 1 - r) * width + c];
        expect(Math.abs(val - mirrorX)).toBeLessThan(1e-4);
        expect(Math.abs(val - mirrorZ)).toBeLessThan(1e-4);
      }
    }

    // Center > mid-radius falloff > far corner
    const centerVal = baked.mask[Math.floor(height / 2) * width + Math.floor(width / 2)];
    const cornerVal = baked.mask[0];
    expect(centerVal).toBeGreaterThan(cornerVal);
    expect(cornerVal).toBeLessThan(0.05);

    // Zero footprints & cleared block produce all-zero mask
    const emptyAo = bakeGroundAoMap([], centroid, bounds);
    expect(emptyAo.mask.every((v) => v === 0)).toBe(true);
    expect(emptyAo.rgba.every((v) => v === 0)).toBe(true);

    const clearedAo = bakeGroundAoMap([squareFeature], centroid, bounds, { clearedBlocks: new Set(['b-ao']) });
    expect(clearedAo.mask.every((v) => v === 0)).toBe(true);
  });

  it('builds road ribbons with highway widths, spike-free sharp corners, and finite upward normals', () => {
    const centroid: [number, number] = [72.855, 19.041];
    expect(resolveRoadWidthMeters({ highway: 'secondary' })).toBe(ROAD_WIDTHS_M.secondary);
    expect(resolveRoadWidthMeters({ highway: 'footway' })).toBe(ROAD_WIDTHS_M.footway);

    // Straight west-to-east secondary road
    const straight = buildRoadRibbonsGeometry([{
      geometry: { type: 'LineString', coordinates: [[72.8548, 19.041], [72.8552, 19.041]] },
      properties: { highway: 'secondary' },
    }], centroid);

    expect(straight.triangleCount).toBeGreaterThanOrEqual(4);
    const sPos = straight.geometry.getAttribute('position').array;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < sPos.length; i += 3) {
      expect(Number.isFinite(sPos[i])).toBe(true);
      if (sPos[i + 2] < minZ) minZ = sPos[i + 2];
      if (sPos[i + 2] > maxZ) maxZ = sPos[i + 2];
    }
    expect(Math.abs((maxZ - minZ) - ROAD_WIDTHS_M.secondary)).toBeLessThan(0.05);

    // Sharp hairpin turn (< 25 degrees) must clamp bevel/miter with no spikes
    const sharp = buildRoadRibbonsGeometry([{
      geometry: {
        type: 'LineString',
        coordinates: [
          [72.8548, 19.041],
          [72.8550, 19.041],
          [72.85482, 19.04103],
        ],
      },
      properties: { highway: 'residential' },
    }], centroid);

    expect(sharp.triangleCount).toBeGreaterThan(4);
    const shPos = sharp.geometry.getAttribute('position').array;
    const shNorm = sharp.geometry.getAttribute('normal').array;
    const maxAllowedHalfSpan = ROAD_WIDTHS_M.residential * 0.5 * 1.85;
    // Bend apex is right at (0, 0) (centroid); check Z spread stays bounded
    for (let i = 0; i < shPos.length; i += 3) {
      expect(Number.isFinite(shPos[i])).toBe(true);
      expect(Math.abs(shPos[i + 2])).toBeLessThan(maxAllowedHalfSpan + 5);
      expect(shNorm[i]).toBe(0);
      expect(shNorm[i + 1]).toBe(1);
      expect(shNorm[i + 2]).toBe(0);
    }
  });
});

describe('facade UVs, shader gating, and roofProps Step 5', () => {
  it('assigns meter wall UVs and per-building facade metadata without NaNs while keeping quality=low disabled', () => {
    expect(PROCEDURAL_DETAIL_ASSUMPTIONS.toLowerCase()).toContain('not surveyed');

    const built = buildBuildingGeometries([sampleFeatures[0]]);
    const geom = built.blocks.get('block-1')!;
    const uv = geom.getAttribute('uv');
    const meta = geom.getAttribute('aFacadeMeta');
    const norm = geom.getAttribute('normal');
    const pos = geom.getAttribute('position');
    expect(uv).toBeDefined();
    expect(meta).toBeDefined();

    let maxU = 0;
    let maxV = 0;
    let wallVerts = 0;
    let roofSentinels = 0;
    for (let i = 0; i < pos.count; i += 1) {
      const u = uv.getX(i);
      const v = uv.getY(i);
      expect(Number.isFinite(u)).toBe(true);
      expect(Number.isFinite(v)).toBe(true);
      if (v >= 0) {
        wallVerts += 1;
        if (u > maxU) maxU = u;
        if (v > maxV) maxV = v;
        expect(meta.getX(i)).toBeGreaterThanOrEqual(0);
        expect(meta.getX(i)).toBeLessThan(1);
        expect(meta.getY(i)).toBeGreaterThan(1.0);
        expect(meta.getZ(i)).toBeGreaterThanOrEqual(2.0);
      } else if (norm.getY(i) > 0.3) {
        roofSentinels += 1;
        expect(u).toBe(-1);
        expect(v).toBe(-1);
      }
    }
    expect(wallVerts).toBeGreaterThanOrEqual(16);
    expect(roofSentinels).toBeGreaterThan(0);
    expect(maxU).toBeGreaterThan(4);
    expect(maxV).toBeGreaterThan(2);

    const lowSat = new BuildingsLayer(sampleFeatures, 'satellite', false);
    expect(lowSat.isFacadeDetailActive()).toBe(false);
    expect(lowSat.getPropCounts()).toEqual({ waterTank: 0, ventPipe: 0, antennaDish: 0 });
    lowSat.dispose();
  });

  it('deterministically places roof props inset >= 0.6 m, above roofs, and non-overlapping', () => {
    const centroid: [number, number] = [72.855, 19.041];
    const mixedBuildings: BuildingFeature[] = Array.from({ length: 40 }, (_, i) => {
      const isLargeFlat = i % 3 === 0;
      const lon = 72.853 + (i % 8) * 0.0005;
      const lat = 19.039 + Math.floor(i / 8) * 0.0005;
      return {
        geometry: {
          type: 'Polygon',
          coordinates: [isLargeFlat ? lShapePolygon(lon, lat, 0.00032) : squarePolygon(lon, lat, 0.00009)],
        },
        properties: {
          building_id: `prop-bldg-${i}`,
          block_id: `block-${i % 2}`,
          clipped_area_m2: isLargeFlat ? 240 : 80,
        },
      };
    });

    const built = buildBuildingGeometries(mixedBuildings, centroid);
    const planA = generateRoofProps(built.roofs);
    const planB = generateRoofPropsFromFeatures(mixedBuildings, centroid);
    expect(planA.placements).toEqual(planB.placements);
    expect(planA.placements.length).toBeGreaterThan(0);

    const roofByBuilding = new Map(built.roofs.map((r) => [r.buildingId, r]));
    const perRoof = new Map<string, typeof planA.placements>();

    for (const p of planA.placements) {
      const roof = roofByBuilding.get(p.buildingId)!;
      expect(roof).toBeDefined();
      const px = p.x;
      const py = -p.z;
      expect(pointInPolygon2D(px, py, roof.outerRing, roof.holes)).toBe(true);
      expect(minEdgeDistanceMeters(px, py, roof.outerRing)).toBeGreaterThanOrEqual(PROP_MIN_INSET_M);

      const expectedY = evaluateRoofHeightAt(roof, px, py);
      expect(Math.abs(p.y - expectedY)).toBeLessThan(1e-4);

      if (p.kind === 'waterTank') expect(roof.roofType).toBe('flatParapet');
      if (p.kind === 'ventPipe') expect(roof.roofType).not.toBe('flatParapet');

      const arr = perRoof.get(p.buildingId) ?? [];
      for (const prev of arr) {
        const dist = Math.hypot(p.x - prev.x, p.z - prev.z);
        expect(dist).toBeGreaterThanOrEqual(p.radiusM + prev.radiusM + 0.34);
      }
      arr.push(p);
      perRoof.set(p.buildingId, arr);
    }

    // Sliver polygon narrower than 1.2 m cleanly yields 0 props
    const sliver: BuildingFeature = {
      geometry: {
        type: 'Polygon',
        coordinates: [[[72.855, 19.041], [72.85505, 19.041], [72.85505, 19.041008], [72.855, 19.041008], [72.855, 19.041]]],
      },
      properties: { building_id: 'sliver-none', block_id: 'b0' },
    };
    expect(generateRoofPropsFromFeatures([sliver]).placements).toEqual([]);
  });
});

describe('BuildingsLayer state, shadows, quality switch, and flag gating', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('fits shadow frustum within bounds and snaps centers stably under tiny camera moves', () => {
    const studyBounds = { minX: -200, maxX: 200, minZ: -180, maxZ: 180, maxY: 11 };
    const sunDir = computeSunDirection(235, 38);
    const baseVisible = { minX: -120, maxX: 120, minZ: -90, maxZ: 90 };
    const tinyMoved = { minX: -119.99, maxX: 120.01, minZ: -89.99, maxZ: 90.01 };

    const fitA = computeShadowFrustum(studyBounds, baseVisible, sunDir, 2048);
    const fitB = computeShadowFrustum(studyBounds, tinyMoved, sunDir, 2048);

    expect(fitA.width).toBeGreaterThanOrEqual(32);
    expect(fitA.height).toBeGreaterThanOrEqual(32);
    expect(fitA.left).toBeLessThan(fitA.right);
    expect(fitA.bottom).toBeLessThan(fitA.top);
    expect(fitA.near).toBeLessThan(fitA.far);
    expect(fitB).toEqual(fitA);
  });

  it('disables shadows when quality=low is requested', () => {
    expect(isLowQualityRequested('?quality=low')).toBe(true);
    expect(isLowQualityRequested('?profile=1')).toBe(false);

    const lowLayer = new BuildingsLayer(sampleFeatures, 'satellite', false);
    expect(lowLayer.areShadowsEnabled()).toBe(false);
    expect(lowLayer.getBlockShadowState('block-1')).toEqual({
      castShadow: false,
      receiveShadow: false,
    });
    lowLayer.dispose();

    const highLayer = new BuildingsLayer(sampleFeatures, 'satellite', true);
    expect(highLayer.areShadowsEnabled()).toBe(true);
    expect(highLayer.getBlockShadowState('block-1')).toEqual({
      castShadow: true,
      receiveShadow: true,
    });
    highLayer.dispose();
  });

  it('hides/shows cleared blocks, fades departing blocks (dropping castShadow below 0.5), and maintains selection highlight visibility', () => {
    let rafId = 0;
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafId += 1;
      rafCallbacks.set(rafId, cb);
      return rafId;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      rafCallbacks.delete(id);
    });
    vi.spyOn(performance, 'now').mockReturnValue(1000);

    const layer = new BuildingsLayer(sampleFeatures, 'massing', true);
    expect(layer.getBlockCount()).toBe(2);
    expect(layer.isBlockVisible('block-1')).toBe(true);
    expect(layer.isBlockVisible('block-2')).toBe(true);

    layer.setSelectedBuildingId('bldg-alpha');
    expect(layer.hasSelectionMesh()).toBe(true);
    expect(layer.isFacadeDetailActive()).toBe(false); // Massing mode keeps facade detail OFF

    layer.setMode('satellite');
    expect(layer.isFacadeDetailActive()).toBe(true);
    layer.setMode('massing');
    expect(layer.isFacadeDetailActive()).toBe(false);

    layer.setClearedBlocks(['block-1'], { fadeMs: 700 });
    expect(layer.isBlockVisible('block-1')).toBe(true);
    expect(layer.isBlockPropVisible('block-1')).toBe(true);
    expect(layer.getBlockShadowState('block-1')?.castShadow).toBe(true);

    // Mid-fade past opacity < 0.5
    const activeCb = [...rafCallbacks.values()][0];
    expect(activeCb).toBeTypeOf('function');
    activeCb(1350);
    expect(layer.getBlockShadowState('block-1')?.castShadow).toBe(false);

    // Finish fade
    const nextCb = [...rafCallbacks.values()].pop()!;
    nextCb(1800);

    expect(layer.isBlockVisible('block-1')).toBe(false);
    expect(layer.isBlockPropVisible('block-1')).toBe(false);
    expect(layer.getBlockMaterialState('block-1')).toEqual({
      opacity: 1,
      transparent: false,
      depthWrite: true,
    });
    expect(layer.isBlockVisible('block-2')).toBe(true);

    layer.setClearedBlocks([], { fadeMs: 0 });
    expect(layer.isBlockVisible('block-1')).toBe(true);
    expect(layer.isBlockPropVisible('block-1')).toBe(true);
    expect(layer.getBlockShadowState('block-1')?.castShadow).toBe(true);
    expect(layer.hasSelectionMesh()).toBe(true);

    layer.setMode('satellite');
    layer.setMode('construction');
    layer.setMode('massing');
    layer.setVisible(false);
    expect(layer.hasSelectionMesh()).toBe(false);
    layer.dispose();
  });

  it('preserves the original fill-extrusion path when USE_THREE_BUILDINGS is false', async () => {
    vi.resetModules();
    vi.doMock('../workspace/three/config', async () => {
      const actual = await vi.importActual<typeof import('../workspace/three/config')>('../workspace/three/config');
      return {
        ...actual,
        USE_THREE_BUILDINGS: false,
      };
    });

    const { addTwinLayers, drawTwin, getThreeBuildingsLayer } = await import('../workspace/TwinLayers');

    const addedLayers: Record<string, unknown>[] = [];
    const addedSources: string[] = [];
    const layoutCalls: Array<[string, string, unknown]> = [];
    const filterCalls: Array<[string, unknown]> = [];

    const mockMap = {
      setLight: vi.fn(),
      getSource: vi.fn((id: string) => (id === 'buildings' ? {} : undefined)),
      addSource: vi.fn((id: string) => { addedSources.push(id); }),
      addLayer: vi.fn((layer: { id: string }) => { addedLayers.push(layer); }),
      getLayer: vi.fn((id: string) =>
        ['existing-volumes', 'departing-volumes', 'proposed-volumes', 'footprints'].includes(id) ? { id } : undefined),
      setLayoutProperty: vi.fn((id: string, prop: string, val: unknown) => { layoutCalls.push([id, prop, val]); }),
      setPaintProperty: vi.fn(),
      setFilter: vi.fn((id: string, filter: unknown) => { filterCalls.push([id, filter]); }),
      setFeatureState: vi.fn(),
    } as unknown as MapInstance;

    await addTwinLayers(mockMap, { type: 'FeatureCollection', features: sampleFeatures as never });

    expect(addedLayers.map((l) => l.id)).toEqual(['existing-volumes', 'departing-volumes', 'proposed-volumes']);
    expect(getThreeBuildingsLayer(mockMap)).toBeUndefined();
    expect(addedSources).toEqual(['proposed']);

    const emptyTwinPlan: TwinPlan = {
      geometry: { type: 'FeatureCollection', features: [] },
      byBuilding: new Map(),
      byBlock: new Map(),
    };
    const frame: SceneFrame = {
      plan: emptyTwinPlan,
      period: 0,
      phases: new Map([['block-1', 'active'], ['block-2', 'existing']]),
      mode: 'massing',
      selected: null,
      speed: 1,
      showBuildings: true,
      showActive: true,
      showComplete: true,
    };

    const stop = drawTwin(mockMap, frame, null, false);
    stop();

    expect(layoutCalls).toContainEqual(['existing-volumes', 'visibility', 'visible']);
    expect(filterCalls.some(([id]) => id === 'existing-volumes')).toBe(true);
    expect(filterCalls.some(([id]) => id === 'departing-volumes')).toBe(true);
  });
});
