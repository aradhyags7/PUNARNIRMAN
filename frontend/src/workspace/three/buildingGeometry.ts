import { BufferAttribute, BufferGeometry, Color, ShapeUtils, Vector2 } from 'three';
import { createSeededRng, hashString, pickWeightedAt, valueNoise2D } from './rng';

export const EARTH_RADIUS_M = 6371008.8;
export const PROCEDURAL_BUILDING_ASSUMPTIONS =
  'Storeys (1–3), roof types (gable/mono-pitch/flat+parapet), and material colors are procedural and illustrative (derived from building_id and footprint geometry; not surveyed).';

const DEG_TO_RAD = Math.PI / 180;
const FALLBACK_CENTROID: [number, number] = [72.855, 19.041];
const UNASSIGNED_BLOCK_ID = '__unassigned__';

const WALL_BASE_HEIGHT_M = 2.6;
const STOREY_HEIGHT_M = 2.8;
const MAX_HEIGHT_JITTER_M = 0.28;
const MIN_WALL_HEIGHT_M = 2.0;
const PITCH_RECTANGULARITY_MIN = 0.75;
const PITCH_MAX_WIDTH_M = 14.0;
const PITCH_MAX_AREA_M2 = 160.0;
const PITCH_MIN_AREA_M2 = 4.0;
const EAVE_OVERHANG_M = 0.15;
const EAVE_FASCIA_M = 0.08;
const PARAPET_HEIGHT_M = 0.25;

export type RoofType = 'gable' | 'mono' | 'flatParapet';
export type RoofMaterialKind =
  | 'corrugatedGrey'
  | 'rustedIron'
  | 'concreteGrey'
  | 'terracotta'
  | 'blueTarp'
  | 'greenTarp';

export interface BuildingFeature {
  geometry: unknown;
  properties: Record<string, unknown> | null;
}

export interface BuildingGeometryStats {
  storeys: Record<1 | 2 | 3, number>;
  roofTypes: Record<RoofType, number>;
  roofTriangles: number;
  wallTriangles: number;
}

export interface BuildingBoundsMeters {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  maxY: number;
}

export interface BuildingRoofRecord {
  buildingId: string;
  blockId: string;
  outerRing: Point2D[];
  holes: Point2D[][];
  obb: OBB;
  roofType: RoofType;
  wallHeight: number;
  pitchSlope: number;
  monoSign: 1 | -1;
}

export interface BuildingBlockMeshes {
  centroid: [number, number];
  blocks: Map<string, BufferGeometry>;
  totalTriangles: number;
  buildingCount: number;
  boundsMeters: BuildingBoundsMeters;
  skippedIds: string[];
  roofs: BuildingRoofRecord[];
  stats: BuildingGeometryStats;
}

export interface DualColorBuffers {
  neutralColors: Float32Array;
  paletteColors: Float32Array;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface OBB {
  centerX: number;
  centerY: number;
  longAxis: Point2D;
  shortAxis: Point2D;
  lengthM: number;
  widthM: number;
  minU: number;
  maxU: number;
  minV: number;
  maxV: number;
  area: number;
}

interface GeometryAccumulator {
  positions: number[];
  normals: number[];
  neutralColors: number[];
  paletteColors: number[];
  uvs: number[];
  facadeMeta: number[];
  indices: number[];
  roofTriangles: number;
  wallTriangles: number;
}

interface Triangle2D {
  a: Point2D;
  b: Point2D;
  c: Point2D;
  band?: number;
}

export const PITCHED_ROOF_WEIGHTS: ReadonlyArray<{ value: RoofMaterialKind; weight: number }> = [
  { value: 'corrugatedGrey', weight: 54 },
  { value: 'concreteGrey', weight: 22 },
  { value: 'rustedIron', weight: 14 },
  { value: 'terracotta', weight: 5 },
  { value: 'blueTarp', weight: 3 },
  { value: 'greenTarp', weight: 2 },
];

export const FLAT_ROOF_WEIGHTS: ReadonlyArray<{ value: RoofMaterialKind; weight: number }> = [
  { value: 'concreteGrey', weight: 66 },
  { value: 'corrugatedGrey', weight: 23 },
  { value: 'rustedIron', weight: 6 },
  { value: 'blueTarp', weight: 3 },
  { value: 'greenTarp', weight: 2 },
];

const ROOF_HEX_PALETTE: Record<RoofMaterialKind, readonly string[]> = {
  corrugatedGrey: ['#a0a6ab', '#aeb4b8', '#90979c'],
  rustedIron: ['#a46a4f', '#925b42', '#b27658'],
  concreteGrey: ['#a8a49c', '#b4b0a8', '#99958d'],
  terracotta: ['#b57058', '#a7644d', '#c17b63'],
  blueTarp: ['#3a6e9b', '#4379a7', '#31628c'],
  greenTarp: ['#42775e', '#4b8368', '#386851'],
};

const WALL_HEX_PALETTE = [
  '#dad1c4',
  '#cfc1b0',
  '#e2dbd0',
  '#cbb4a3',
  '#beb7ad',
  '#d6c7b3',
  '#b6ada2',
] as const;

const ROOF_SATURATION_SCALE = 0.75;
const ROOF_COHERENCE_CELL_M = 42;
const tempColor = new Color();
const tempHsl = { h: 0, s: 0, l: 0 };

function hexToLinear(hex: string, brightness: number, saturationScale = 1): [number, number, number] {
  tempColor.set(hex);
  if (saturationScale !== 1) {
    tempColor.getHSL(tempHsl);
    tempColor.setHSL(tempHsl.h, clamp(tempHsl.s * saturationScale, 0, 1), tempHsl.l);
  }
  return [
    clamp(tempColor.r * brightness, 0, 1.25),
    clamp(tempColor.g * brightness, 0, 1.25),
    clamp(tempColor.b * brightness, 0, 1.25),
  ];
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function createAccumulator(): GeometryAccumulator {
  return {
    positions: [],
    normals: [],
    neutralColors: [],
    paletteColors: [],
    uvs: [],
    facadeMeta: [],
    indices: [],
    roofTriangles: 0,
    wallTriangles: 0,
  };
}

export function extractPolygons(geometry: unknown): number[][][][] {
  if (!geometry || typeof geometry !== 'object') return [];
  const candidate = geometry as { type?: unknown; coordinates?: unknown };
  if (candidate.type === 'Polygon' && Array.isArray(candidate.coordinates)) {
    return [candidate.coordinates as number[][][]];
  }
  if (candidate.type === 'MultiPolygon' && Array.isArray(candidate.coordinates)) {
    return candidate.coordinates as number[][][][];
  }
  return [];
}

export function computeStudyCentroid(features: readonly BuildingFeature[]): [number, number] {
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;

  for (const feature of features) {
    for (const polygon of extractPolygons(feature.geometry)) {
      const outer = polygon[0];
      if (!Array.isArray(outer)) continue;
      for (const coord of outer) {
        if (!Array.isArray(coord) || coord.length < 2) continue;
        const [lon, lat] = coord;
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
      }
    }
  }

  if (!Number.isFinite(minLon) || !Number.isFinite(minLat)) {
    return [...FALLBACK_CENTROID];
  }
  return [(minLon + maxLon) / 2, (minLat + maxLat) / 2];
}

export function projectLonLatToMeters(lon: number, lat: number, centroid: [number, number]): Point2D {
  const cosLat = Math.cos(centroid[1] * DEG_TO_RAD);
  return {
    x: (lon - centroid[0]) * DEG_TO_RAD * EARTH_RADIUS_M * cosLat,
    y: (lat - centroid[1]) * DEG_TO_RAD * EARTH_RADIUS_M,
  };
}

export function cleanProjectedRing(rawRing: unknown, centroid: [number, number]): Point2D[] {
  if (!Array.isArray(rawRing)) return [];
  const points: Point2D[] = [];
  for (const coord of rawRing) {
    if (!Array.isArray(coord) || coord.length < 2) continue;
    const [lon, lat] = coord;
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    const projected = projectLonLatToMeters(lon, lat, centroid);
    const prev = points[points.length - 1];
    if (!prev || Math.hypot(projected.x - prev.x, projected.y - prev.y) > 1e-5) {
      points.push(projected);
    }
  }
  if (points.length >= 2) {
    const first = points[0];
    const last = points[points.length - 1];
    if (Math.hypot(last.x - first.x, last.y - first.y) <= 1e-5) {
      points.pop();
    }
  }
  return points.length >= 3 ? points : [];
}

export function signedArea(ring: readonly Point2D[]): number {
  let area2 = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    area2 += a.x * b.y - b.x * a.y;
  }
  return area2 * 0.5;
}

function pointInRing2D(px: number, py: number, ring: readonly Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].x;
    const yi = ring[i].y;
    const xj = ring[j].x;
    const yj = ring[j].y;
    if ((yi > py) !== (yj > py)) {
      const xHit = ((xj - xi) * (py - yi)) / (yj - yi) + xi;
      if (px < xHit) inside = !inside;
    }
  }
  return inside;
}

export function pointInPolygon2D(
  px: number,
  py: number,
  outer: readonly Point2D[],
  holes: readonly Point2D[][] = [],
): boolean {
  if (!pointInRing2D(px, py, outer)) return false;
  for (const hole of holes) {
    if (pointInRing2D(px, py, hole)) return false;
  }
  return true;
}

export function minEdgeDistanceMeters(px: number, py: number, ring: readonly Point2D[]): number {
  let minD2 = Infinity;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const abLen2 = abx * abx + aby * aby;
    let t = abLen2 > 1e-10 ? ((px - a.x) * abx + (py - a.y) * aby) / abLen2 : 0;
    t = Math.min(1, Math.max(0, t));
    const cx = a.x + abx * t;
    const cy = a.y + aby * t;
    const d2 = (px - cx) * (px - cx) + (py - cy) * (py - cy);
    if (d2 < minD2) minD2 = d2;
  }
  return Math.sqrt(minD2);
}

export function evaluateRoofHeightAt(roof: BuildingRoofRecord, px: number, py: number): number {
  if (roof.roofType === 'flatParapet') {
    return roof.wallHeight;
  }
  const v = (px - roof.obb.centerX) * roof.obb.shortAxis.x + (py - roof.obb.centerY) * roof.obb.shortAxis.y;
  const halfW = roof.obb.widthM * 0.5;
  if (roof.roofType === 'gable') {
    return Math.max(MIN_WALL_HEIGHT_M * 0.8, roof.wallHeight + (halfW - Math.abs(v)) * roof.pitchSlope);
  }
  const offsetV = roof.monoSign > 0 ? v + halfW : halfW - v;
  return Math.max(MIN_WALL_HEIGHT_M * 0.8, roof.wallHeight + offsetV * roof.pitchSlope);
}

function orientRing(ring: Point2D[], wantCounterClockwise: boolean): Point2D[] {
  return (signedArea(ring) > 0) === wantCounterClockwise ? ring : [...ring].reverse();
}

function cross2D(o: Point2D, a: Point2D, b: Point2D): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

function convexHull(points: readonly Point2D[]): Point2D[] {
  const sorted = [...points].sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  if (sorted.length <= 3) return sorted;

  const lower: Point2D[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross2D(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }

  const upper: Point2D[] = [];
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const p = sorted[i];
    while (upper.length >= 2 && cross2D(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }

  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

export function computeMinimumAreaOBB(ring: readonly Point2D[]): OBB {
  const hull = convexHull(ring);
  let bestArea = Infinity;
  let bestAxis: Point2D = { x: 1, y: 0 };
  let bestMinU = 0;
  let bestMaxU = 0;
  let bestMinV = 0;
  let bestMaxV = 0;

  const testDirection = (ux: number, uy: number) => {
    const vx = -uy;
    const vy = ux;
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const p of hull) {
      const u = p.x * ux + p.y * uy;
      const v = p.x * vx + p.y * vy;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const area = (maxU - minU) * (maxV - minV);
    if (area < bestArea) {
      bestArea = area;
      bestAxis = { x: ux, y: uy };
      bestMinU = minU;
      bestMaxU = maxU;
      bestMinV = minV;
      bestMaxV = maxV;
    }
  };

  for (let i = 0; i < hull.length; i += 1) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > 1e-6) {
      testDirection((b.x - a.x) / len, (b.y - a.y) / len);
    }
  }

  if (!Number.isFinite(bestArea)) {
    testDirection(1, 0);
  }

  let spanU = bestMaxU - bestMinU;
  let spanV = bestMaxV - bestMinV;
  let longAxis = bestAxis;
  let shortAxis: Point2D = { x: -bestAxis.y, y: bestAxis.x };
  let minU = bestMinU;
  let maxU = bestMaxU;
  let minV = bestMinV;
  let maxV = bestMaxV;

  if (spanU < spanV) {
    longAxis = shortAxis;
    shortAxis = { x: -longAxis.y, y: longAxis.x };
    minU = bestMinV;
    maxU = bestMaxV;
    minV = -bestMaxU;
    maxV = -bestMinU;
    [spanU, spanV] = [spanV, spanU];
  }

  const midU = (minU + maxU) * 0.5;
  const midV = (minV + maxV) * 0.5;
  return {
    centerX: longAxis.x * midU + shortAxis.x * midV,
    centerY: longAxis.y * midU + shortAxis.y * midV,
    longAxis,
    shortAxis,
    lengthM: spanU,
    widthM: spanV,
    minU,
    maxU,
    minV,
    maxV,
    area: Math.max(bestArea, 1e-6),
  };
}

function segmentsIntersectProper(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D): boolean {
  const d1 = cross2D(b1, b2, a1);
  const d2 = cross2D(b1, b2, a2);
  const d3 = cross2D(a1, a2, b1);
  const d4 = cross2D(a1, a2, b2);
  return ((d1 > 1e-7 && d2 < -1e-7) || (d1 < -1e-7 && d2 > 1e-7))
    && ((d3 > 1e-7 && d4 < -1e-7) || (d3 < -1e-7 && d4 > 1e-7));
}

export function isSimplePolygon(ring: readonly Point2D[]): boolean {
  const n = ring.length;
  if (n < 3) return false;
  for (let i = 0; i < n; i += 1) {
    const a1 = ring[i];
    const a2 = ring[(i + 1) % n];
    if (Math.hypot(a2.x - a1.x, a2.y - a1.y) < 1e-5) return false;
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue;
      if (segmentsIntersectProper(a1, a2, ring[j], ring[(j + 1) % n])) {
        return false;
      }
    }
  }
  return true;
}

/** Offsets a CCW outer polygon by signed distance (+outward, -inward) with miter clamp. */
export function offsetPolygonCCW(ring: readonly Point2D[], distance: number): Point2D[] | null {
  const n = ring.length;
  if (n < 3) return null;
  const maxMiter = Math.abs(distance) * 2.2;
  const result: Point2D[] = [];

  for (let i = 0; i < n; i += 1) {
    const prev = ring[(i - 1 + n) % n];
    const curr = ring[i];
    const next = ring[(i + 1) % n];

    const e1x = curr.x - prev.x;
    const e1y = curr.y - prev.y;
    const l1 = Math.hypot(e1x, e1y);
    const e2x = next.x - curr.x;
    const e2y = next.y - curr.y;
    const l2 = Math.hypot(e2x, e2y);
    if (l1 < 1e-5 || l2 < 1e-5) return null;

    // Outward normals for CCW ring: (ey, -ex)
    const n1x = e1y / l1;
    const n1y = -e1x / l1;
    const n2x = e2y / l2;
    const n2y = -e2x / l2;

    const bx = n1x + n2x;
    const by = n1y + n2y;
    const bLen2 = bx * bx + by * by;
    if (bLen2 < 1e-6) {
      result.push({ x: curr.x + n1x * distance, y: curr.y + n1y * distance });
      continue;
    }

    const scale = 2.0 / bLen2;
    let ox = bx * scale * distance;
    let oy = by * scale * distance;
    const oLen = Math.hypot(ox, oy);
    if (!Number.isFinite(oLen)) return null;
    if (oLen > maxMiter) {
      const f = maxMiter / oLen;
      ox *= f;
      oy *= f;
    }
    result.push({ x: curr.x + ox, y: curr.y + oy });
  }

  if (!isSimplePolygon(result)) return null;
  if (signedArea(result) <= 0.05) return null;
  return result;
}

function splitRingByScalarLine(
  ring: readonly Point2D[],
  evalScalar: (p: Point2D) => number,
): Point2D[] {
  const out: Point2D[] = [];
  const n = ring.length;
  for (let i = 0; i < n; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    out.push(a);
    const sa = evalScalar(a);
    const sb = evalScalar(b);
    if ((sa > 1e-5 && sb < -1e-5) || (sa < -1e-5 && sb > 1e-5)) {
      const t = sa / (sa - sb);
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  return out;
}

function splitTrianglesByLine(
  triangles: readonly Triangle2D[],
  evalScalar: (p: Point2D) => number,
  assignBand = false,
): Triangle2D[] {
  const result: Triangle2D[] = [];

  for (const tri of triangles) {
    const pts = [tri.a, tri.b, tri.c];
    const vals = [evalScalar(tri.a), evalScalar(tri.b), evalScalar(tri.c)];
    const positive: Point2D[] = [];
    const negative: Point2D[] = [];

    for (let i = 0; i < 3; i += 1) {
      const curr = pts[i];
      const next = pts[(i + 1) % 3];
      const sCurr = vals[i];
      const sNext = vals[(i + 1) % 3];

      if (sCurr >= -1e-6) positive.push(curr);
      if (sCurr <= 1e-6) negative.push(curr);

      if ((sCurr > 1e-6 && sNext < -1e-6) || (sCurr < -1e-6 && sNext > 1e-6)) {
        const t = sCurr / (sCurr - sNext);
        const mid = { x: curr.x + (next.x - curr.x) * t, y: curr.y + (next.y - curr.y) * t };
        positive.push(mid);
        negative.push(mid);
      }
    }

    const pushFan = (poly: Point2D[], bandOffset: number) => {
      // Deduplicate tiny adjacent edges
      const clean: Point2D[] = [];
      for (const p of poly) {
        const prev = clean[clean.length - 1];
        if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 1e-6) clean.push(p);
      }
      if (clean.length >= 2 && Math.hypot(clean[clean.length - 1].x - clean[0].x, clean[clean.length - 1].y - clean[0].y) <= 1e-6) {
        clean.pop();
      }
      for (let k = 1; k + 1 < clean.length; k += 1) {
        const area = Math.abs(cross2D(clean[0], clean[k], clean[k + 1])) * 0.5;
        if (area > 1e-6) {
          result.push({
            a: clean[0],
            b: clean[k],
            c: clean[k + 1],
            band: assignBand ? (tri.band ?? 0) + bandOffset : tri.band,
          });
        }
      }
    };

    const straddles = (vals.some((v) => v > 1e-6) && vals.some((v) => v < -1e-6));
    if (!straddles) {
      result.push({
        ...tri,
        band: assignBand ? (tri.band ?? 0) + (vals[0] + vals[1] + vals[2] >= 0 ? 1 : 0) : tri.band,
      });
    } else {
      pushFan(negative, 0);
      pushFan(positive, 1);
    }
  }

  return result;
}

function pushVertex(
  acc: GeometryAccumulator,
  x: number,
  y: number,
  z: number,
  nx: number,
  ny: number,
  nz: number,
  neutralRgb: readonly [number, number, number],
  paletteRgb: readonly [number, number, number],
  u = -1,
  v = -1,
  facadeSeed = 0,
  edgeLength = 0,
  eaveHeight = 0,
): number {
  const index = acc.positions.length / 3;
  acc.positions.push(x, y, z);
  acc.normals.push(nx, ny, nz);
  acc.neutralColors.push(neutralRgb[0], neutralRgb[1], neutralRgb[2]);
  acc.paletteColors.push(paletteRgb[0], paletteRgb[1], paletteRgb[2]);
  acc.uvs.push(u, v);
  acc.facadeMeta.push(facadeSeed, edgeLength, eaveHeight);
  return index;
}

function computeCornerAoFactors(ring: readonly Point2D[]): number[] {
  const n = ring.length;
  const factors = new Array<number>(n).fill(1.0);
  for (let i = 0; i < n; i += 1) {
    const prev = ring[(i - 1 + n) % n];
    const curr = ring[i];
    const next = ring[(i + 1) % n];
    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);
    if (len1 < 1e-5 || len2 < 1e-5) continue;
    const sinTurn = (v1x * v2y - v1y * v2x) / (len1 * len2);
    // Re-entrant corners (sinTurn < -0.15) receive deeper corner AO; crisp right angles get subtle AO
    factors[i] = sinTurn < -0.15 ? 0.84 : sinTurn > 0.35 ? 0.96 : 0.98;
  }
  return factors;
}

function emitWallRing(
  acc: GeometryAccumulator,
  ring: readonly Point2D[],
  bottomHeightFn: (p: Point2D) => number,
  topHeightFn: (p: Point2D) => number,
  wallNeutral: readonly [number, number, number],
  wallPalette: readonly [number, number, number],
  inwardNormals = false,
  baseAo = 0.65,
  topAo = 1.0,
  facadeInfo?: { seed01: number; eaveHeight: number },
): void {
  const corners = computeCornerAoFactors(ring);
  const n = ring.length;
  for (let i = 0; i < n; i += 1) {
    const p0 = ring[i];
    const p1 = ring[(i + 1) % n];
    const dx = p1.x - p0.x;
    const dz = p0.y - p1.y; // z = -north
    const len = Math.hypot(dx, dz);
    if (len < 1e-5) continue;

    const sign = inwardNormals ? -1 : 1;
    const nx = (-dz / len) * sign;
    const nz = (dx / len) * sign;

    const b0 = bottomHeightFn(p0);
    const b1 = bottomHeightFn(p1);
    const t0 = topHeightFn(p0);
    const t1 = topHeightFn(p1);
    if (t0 <= b0 + 1e-4 && t1 <= b1 + 1e-4) continue;

    const c0 = corners[i];
    const c1 = corners[(i + 1) % n];
    const s0b = baseAo * c0;
    const s1b = baseAo * c1;
    const s0t = topAo * (0.94 + 0.06 * c0);
    const s1t = topAo * (0.94 + 0.06 * c1);

    const hasFacade = !inwardNormals && facadeInfo !== undefined;
    const u0 = hasFacade ? 0 : -1;
    const u1 = hasFacade ? len : -1;
    const vB0 = hasFacade ? b0 : -1;
    const vB1 = hasFacade ? b1 : -1;
    const vT0 = hasFacade ? t0 : -1;
    const vT1 = hasFacade ? t1 : -1;
    const seed = hasFacade ? facadeInfo.seed01 : 0;
    const edgeLen = hasFacade ? len : 0;
    const eaveH = hasFacade ? facadeInfo.eaveHeight : 0;

    const v0 = pushVertex(
      acc, p0.x, b0, -p0.y, nx, 0, nz,
      [wallNeutral[0] * s0b, wallNeutral[1] * s0b, wallNeutral[2] * s0b],
      [wallPalette[0] * s0b, wallPalette[1] * s0b, wallPalette[2] * s0b],
      u0, vB0, seed, edgeLen, eaveH,
    );
    const v1 = pushVertex(
      acc, p1.x, b1, -p1.y, nx, 0, nz,
      [wallNeutral[0] * s1b, wallNeutral[1] * s1b, wallNeutral[2] * s1b],
      [wallPalette[0] * s1b, wallPalette[1] * s1b, wallPalette[2] * s1b],
      u1, vB1, seed, edgeLen, eaveH,
    );
    const v2 = pushVertex(
      acc, p1.x, t1, -p1.y, nx, 0, nz,
      [wallNeutral[0] * s1t, wallNeutral[1] * s1t, wallNeutral[2] * s1t],
      [wallPalette[0] * s1t, wallPalette[1] * s1t, wallPalette[2] * s1t],
      u1, vT1, seed, edgeLen, eaveH,
    );
    const v3 = pushVertex(
      acc, p0.x, t0, -p0.y, nx, 0, nz,
      [wallNeutral[0] * s0t, wallNeutral[1] * s0t, wallNeutral[2] * s0t],
      [wallPalette[0] * s0t, wallPalette[1] * s0t, wallPalette[2] * s0t],
      u0, vT0, seed, edgeLen, eaveH,
    );

    if (inwardNormals) {
      acc.indices.push(v0, v3, v2, v0, v2, v1);
    } else {
      acc.indices.push(v0, v1, v2, v0, v2, v3);
    }
    acc.wallTriangles += 2;
  }
}

function emitOriented3DTriangle(
  acc: GeometryAccumulator,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  wantUpwardNormal: boolean,
  neutralA: readonly [number, number, number],
  paletteA: readonly [number, number, number],
  neutralB: readonly [number, number, number],
  paletteB: readonly [number, number, number],
  neutralC: readonly [number, number, number],
  paletteC: readonly [number, number, number],
): boolean {
  let ux = bx - ax;
  let uy = by - ay;
  let uz = bz - az;
  let vx = cx - ax;
  let vy = cy - ay;
  let vz = cz - az;

  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;

  if ((wantUpwardNormal && ny < 0) || (!wantUpwardNormal && ny > 0)) {
    [bx, cx] = [cx, bx];
    [by, cy] = [cy, by];
    [bz, cz] = [cz, bz];
    [neutralB, neutralC] = [neutralC, neutralB];
    [paletteB, paletteC] = [paletteC, paletteB];
    ux = bx - ax;
    uy = by - ay;
    uz = bz - az;
    vx = cx - ax;
    vy = cy - ay;
    vz = cz - az;
    nx = uy * vz - uz * vy;
    ny = uz * vx - ux * vz;
    nz = ux * vy - uy * vx;
  }

  const len = Math.hypot(nx, ny, nz);
  if (!Number.isFinite(len) || len < 1e-6) return false;
  nx /= len;
  ny /= len;
  nz /= len;

  const v0 = pushVertex(acc, ax, ay, az, nx, ny, nz, neutralA, paletteA);
  const v1 = pushVertex(acc, bx, by, bz, nx, ny, nz, neutralB, paletteB);
  const v2 = pushVertex(acc, cx, cy, cz, nx, ny, nz, neutralC, paletteC);
  acc.indices.push(v0, v1, v2);
  acc.roofTriangles += 1;
  return true;
}

export function triangulateRings2D(outer: readonly Point2D[], holes: readonly Point2D[][] = []): Triangle2D[] {
  const contourVec = outer.map((pt) => new Vector2(pt.x, pt.y));
  const holeVecs = holes.map((hole) => hole.map((pt) => new Vector2(pt.x, pt.y)));
  const rawTris = ShapeUtils.triangulateShape(contourVec, holeVecs);
  const pts: Point2D[] = [...outer, ...holes.flat()];
  const tris: Triangle2D[] = [];
  for (const [i0, i1, i2] of rawTris) {
    const a = pts[i0];
    const b = pts[i1];
    const c = pts[i2];
    if (!a || !b || !c) continue;
    if (Math.abs(cross2D(a, b, c)) * 0.5 > 1e-5) {
      tris.push({ a, b, c });
    }
  }
  return tris;
}

interface BuildingPlan {
  storeys: 1 | 2 | 3;
  wallHeight: number;
  roofChoice: 'pitched' | 'flat';
  pitchedKind: 'gable' | 'mono';
  pitchSlope: number;
  monoSign: 1 | -1;
  roofKind: RoofMaterialKind;
  roofNeutral: [number, number, number];
  roofPalette: [number, number, number];
  wallNeutral: [number, number, number];
  wallPalette: [number, number, number];
}

function sampleBuildingPlan(
  feature: BuildingFeature,
  fallbackAreaM2: number,
  centerX: number,
  centerY: number,
): BuildingPlan {
  const buildingId = String(feature.properties?.building_id ?? '');
  const rng = createSeededRng(buildingId);

  const rawArea = feature.properties?.clipped_area_m2 ?? feature.properties?.source_area_m2;
  const areaM2 = typeof rawArea === 'number' && Number.isFinite(rawArea) && rawArea > 0 ? rawArea : fallbackAreaM2;

  const areaBias = clamp((areaM2 - 20) / 100, 0, 1) * 0.24;
  const storeyRoll = rng() + areaBias;
  const storeys: 1 | 2 | 3 = storeyRoll < 0.56 ? 1 : storeyRoll < 0.90 ? 2 : 3;

  const heightJitter = (rng() * 2 - 1) * MAX_HEIGHT_JITTER_M;
  const wallHeight = Math.max(MIN_WALL_HEIGHT_M, WALL_BASE_HEIGHT_M + (storeys - 1) * STOREY_HEIGHT_M + heightJitter);

  const pitchedKind: 'gable' | 'mono' = rng() < 0.5 ? 'mono' : 'gable';
  const pitchDeg = 8 + rng() * 10;
  const pitchSlope = Math.tan(pitchDeg * DEG_TO_RAD);
  const monoSign: 1 | -1 = rng() < 0.5 ? 1 : -1;

  const spatialField = valueNoise2D(centerX, centerY, ROOF_COHERENCE_CELL_M, 17);
  const spatialTone = 0.93 + 0.14 * valueNoise2D(centerX + 97, centerY - 63, ROOF_COHERENCE_CELL_M * 1.15, 53);

  const roofBright = (0.98 + rng() * 0.22) * (0.86 + 0.20 * spatialTone);
  const wallBright = 0.96 + rng() * 0.16;
  const neutralTone = 0.92 + rng() * 0.14;

  const wallHex = WALL_HEX_PALETTE[Math.floor(rng() * WALL_HEX_PALETTE.length)];
  const wallPalette = hexToLinear(wallHex, wallBright);
  const wallNeutral: [number, number, number] = [neutralTone, neutralTone, neutralTone];

  const roofNeutralTone = clamp(neutralTone * 1.03, 0.85, 1.12);
  const roofNeutral: [number, number, number] = [roofNeutralTone, roofNeutralTone, roofNeutralTone];

  // Blend hash(building_id) with coarse spatial noise so neighboring roofs share tone clusters.
  const pitchedRoll = clamp(0.68 * spatialField + 0.32 * rng(), 0, 0.999999);
  const roofRollPitched = pickWeightedAt(pitchedRoll, PITCHED_ROOF_WEIGHTS);
  void rng(); // preserve flat roll slot in stream
  const pitchedVariantIdx = Math.floor(rng() * 3);
  const roofHexList = ROOF_HEX_PALETTE[roofRollPitched];

  return {
    storeys,
    wallHeight,
    roofChoice: 'pitched',
    pitchedKind,
    pitchSlope,
    monoSign,
    roofKind: roofRollPitched,
    roofNeutral,
    roofPalette: hexToLinear(roofHexList[pitchedVariantIdx % roofHexList.length], roofBright, ROOF_SATURATION_SCALE),
    wallNeutral,
    wallPalette,
  };
}

function appendFlatParapetPolygon(
  acc: GeometryAccumulator,
  orientedOuter: Point2D[],
  orientedHoles: Point2D[][],
  obb: OBB,
  wallHeight: number,
  wallNeutral: readonly [number, number, number],
  wallPalette: readonly [number, number, number],
  roofNeutral: readonly [number, number, number],
  roofPalette: readonly [number, number, number],
  facadeInfo: { seed01: number; eaveHeight: number },
): void {
  const parapetWidth = clamp(Math.min(0.18, obb.widthM * 0.12), 0.08, 0.18);
  const innerRing = orientedHoles.length === 0 ? offsetPolygonCCW(orientedOuter, -parapetWidth) : null;
  const outerArea = Math.abs(signedArea(orientedOuter));
  const useParapet = innerRing !== null && signedArea(innerRing) > outerArea * 0.25;

  const copingNeutral: [number, number, number] = [
    wallNeutral[0] * 0.96, wallNeutral[1] * 0.96, wallNeutral[2] * 0.96,
  ];
  const copingPalette: [number, number, number] = [
    wallPalette[0] * 0.96, wallPalette[1] * 0.96, wallPalette[2] * 0.96,
  ];

  const roofTopHeight = useParapet ? wallHeight + PARAPET_HEIGHT_M : wallHeight;

  // Outer walls run continuously from ground (0) to parapet top (or slab edge)
  emitWallRing(
    acc, orientedOuter, () => 0, () => roofTopHeight,
    wallNeutral, wallPalette, false, 0.65, 1.0, facadeInfo,
  );
  for (const hole of orientedHoles) {
    emitWallRing(acc, hole, () => 0, () => wallHeight, wallNeutral, wallPalette, false, 0.65, 1.0, facadeInfo);
  }

  if (useParapet && innerRing) {
    const innerCW = orientRing(innerRing, false);
    // Inner parapet drop walls (inward-facing toward the roof courtyard)
    emitWallRing(
      acc, innerRing, () => wallHeight, () => roofTopHeight,
      wallNeutral, wallPalette, true, 0.80, 0.98,
    );

    // Parapet top coping annulus
    const copingTris = triangulateRings2D(orientedOuter, [innerCW]);
    const copingN: [number, number, number] = [copingNeutral[0] * 1.02, copingNeutral[1] * 1.02, copingNeutral[2] * 1.02];
    const copingP: [number, number, number] = [copingPalette[0] * 1.02, copingPalette[1] * 1.02, copingPalette[2] * 1.02];
    for (const tri of copingTris) {
      emitOriented3DTriangle(
        acc,
        tri.a.x, roofTopHeight, -tri.a.y,
        tri.b.x, roofTopHeight, -tri.b.y,
        tri.c.x, roofTopHeight, -tri.c.y,
        true,
        copingN, copingP, copingN, copingP, copingN, copingP,
      );
    }

    // Recessed flat slab darkened at edges near parapet shadow
    const slabTris = triangulateRings2D(innerRing);
    const slabN: [number, number, number] = [roofNeutral[0] * 0.85, roofNeutral[1] * 0.85, roofNeutral[2] * 0.85];
    const slabP: [number, number, number] = [roofPalette[0] * 0.85, roofPalette[1] * 0.85, roofPalette[2] * 0.85];
    for (const tri of slabTris) {
      emitOriented3DTriangle(
        acc,
        tri.a.x, wallHeight, -tri.a.y,
        tri.b.x, wallHeight, -tri.b.y,
        tri.c.x, wallHeight, -tri.c.y,
        true,
        slabN, slabP, slabN, slabP, slabN, slabP,
      );
    }
    return;
  }

  // Fallback crisp flat slab (when courtyard hole present or polygon too narrow for inner parapet)
  const slabTris = triangulateRings2D(orientedOuter, orientedHoles);
  const edgeN: [number, number, number] = [roofNeutral[0] * 0.90, roofNeutral[1] * 0.90, roofNeutral[2] * 0.90];
  const edgeP: [number, number, number] = [roofPalette[0] * 0.90, roofPalette[1] * 0.90, roofPalette[2] * 0.90];
  for (const tri of slabTris) {
    emitOriented3DTriangle(
      acc,
      tri.a.x, wallHeight, -tri.a.y,
      tri.b.x, wallHeight, -tri.b.y,
      tri.c.x, wallHeight, -tri.c.y,
      true,
      edgeN, edgeP, edgeN, edgeP, edgeN, edgeP,
    );
  }
}

function appendPolygon(
  acc: GeometryAccumulator,
  rawRings: number[][][],
  centroid: [number, number],
  feature: BuildingFeature,
  blockId: string,
  roofs?: BuildingRoofRecord[],
  stats?: BuildingGeometryStats,
  recordPrimaryStats = false,
): boolean {
  if (!rawRings.length) return false;
  const outer = cleanProjectedRing(rawRings[0], centroid);
  if (outer.length < 3) return false;
  const polyArea = Math.abs(signedArea(outer));
  if (polyArea < 1e-2) return false;

  const orientedOuter = orientRing(outer, true);
  const orientedHoles: Point2D[][] = [];
  for (let i = 1; i < rawRings.length; i += 1) {
    const hole = cleanProjectedRing(rawRings[i], centroid);
    if (hole.length >= 3 && Math.abs(signedArea(hole)) >= 1e-2) {
      orientedHoles.push(orientRing(hole, false));
    }
  }

  const obb = computeMinimumAreaOBB(orientedOuter);
  const rectangularity = polyArea / obb.area;

  const buildingId = String(feature.properties?.building_id ?? '');
  const seed01 = (hashString(buildingId) % 100000) / 100000;
  const flatRng = createSeededRng(`${buildingId}:flat`);
  const plan = sampleBuildingPlan(feature, polyArea, obb.centerX, obb.centerY);
  const facadeInfo = { seed01, eaveHeight: plan.wallHeight };

  const canPitch =
    orientedHoles.length === 0
    && rectangularity >= PITCH_RECTANGULARITY_MIN
    && obb.widthM <= PITCH_MAX_WIDTH_M
    && polyArea <= PITCH_MAX_AREA_M2
    && polyArea >= PITCH_MIN_AREA_M2
    && orientedOuter.length <= 24;

  let actualRoofType: RoofType = 'flatParapet';

  if (canPitch) {
    const overhang = offsetPolygonCCW(orientedOuter, EAVE_OVERHANG_M);
    const roofRing = overhang ?? orientedOuter;
    const hasOverhang = overhang !== null && overhang.length === orientedOuter.length;
    const baseRoofTris = triangulateRings2D(roofRing);

    if (baseRoofTris.length > 0) {
      actualRoofType = plan.pitchedKind;
      const toU = (p: Point2D) => (p.x - obb.centerX) * obb.longAxis.x + (p.y - obb.centerY) * obb.longAxis.y;
      const toV = (p: Point2D) => (p.x - obb.centerX) * obb.shortAxis.x + (p.y - obb.centerY) * obb.shortAxis.y;
      const halfW = obb.widthM * 0.5;
      const roofHeightAt = (p: Point2D): number => {
        const v = toV(p);
        if (plan.pitchedKind === 'gable') {
          return Math.max(MIN_WALL_HEIGHT_M * 0.8, plan.wallHeight + (halfW - Math.abs(v)) * plan.pitchSlope);
        }
        const offsetV = plan.monoSign > 0 ? v + halfW : halfW - v;
        return Math.max(MIN_WALL_HEIGHT_M * 0.8, plan.wallHeight + offsetV * plan.pitchSlope);
      };

      const perimeterForWalls = plan.pitchedKind === 'gable'
        ? splitRingByScalarLine(orientedOuter, toV)
        : orientedOuter;

      emitWallRing(
        acc, perimeterForWalls, () => 0, roofHeightAt,
        plan.wallNeutral, plan.wallPalette, false, 0.65, 1.0, facadeInfo,
      );

      let splitTris = plan.pitchedKind === 'gable'
        ? splitTrianglesByLine(baseRoofTris, toV, false)
        : baseRoofTris;

      // Subtle low-contrast corrugated bands along slope direction for non-concrete roofs
      if (plan.roofKind !== 'concreteGrey' && obb.lengthM > 2.2) {
        const seamSplits = [-0.25 * obb.lengthM, 0, 0.25 * obb.lengthM];
        for (const uSplit of seamSplits) {
          splitTris = splitTrianglesByLine(splitTris, (p) => toU(p) - uSplit, true);
        }
      }

      const roofEdgeShade = (p: Point2D, band = 0): number => {
        const uRatio = Math.abs(toU(p)) / Math.max(obb.lengthM * 0.5, 0.5);
        const vRatio = clamp(Math.abs(toV(p)) / Math.max(halfW, 0.5), 0, 1);
        const edgeProx = clamp(Math.max(uRatio, vRatio), 0, 1);
        const edgeAo = 1.03 - 0.13 * edgeProx; // darker near eaves (0.90), brighter at ridge (1.03)
        const stripe = plan.roofKind !== 'concreteGrey' ? (band % 2 === 0 ? 0.965 : 1.035) : 1.0;
        return edgeAo * stripe;
      };

      for (const tri of splitTris) {
        const sA = roofEdgeShade(tri.a, tri.band);
        const sB = roofEdgeShade(tri.b, tri.band);
        const sC = roofEdgeShade(tri.c, tri.band);
        emitOriented3DTriangle(
          acc,
          tri.a.x, roofHeightAt(tri.a), -tri.a.y,
          tri.b.x, roofHeightAt(tri.b), -tri.b.y,
          tri.c.x, roofHeightAt(tri.c), -tri.c.y,
          true,
          [plan.roofNeutral[0] * sA, plan.roofNeutral[1] * sA, plan.roofNeutral[2] * sA],
          [plan.roofPalette[0] * sA, plan.roofPalette[1] * sA, plan.roofPalette[2] * sA],
          [plan.roofNeutral[0] * sB, plan.roofNeutral[1] * sB, plan.roofNeutral[2] * sB],
          [plan.roofPalette[0] * sB, plan.roofPalette[1] * sB, plan.roofPalette[2] * sB],
          [plan.roofNeutral[0] * sC, plan.roofNeutral[1] * sC, plan.roofNeutral[2] * sC],
          [plan.roofPalette[0] * sC, plan.roofPalette[1] * sC, plan.roofPalette[2] * sC],
        );
      }

      if (hasOverhang) {
        const fasciaRing = plan.pitchedKind === 'gable'
          ? splitRingByScalarLine(overhang, toV)
          : overhang;
        emitWallRing(
          acc,
          fasciaRing,
          (p) => roofHeightAt(p) - EAVE_FASCIA_M,
          roofHeightAt,
          plan.roofNeutral,
          plan.roofPalette,
          false,
          0.78,
          0.92,
        );
        // Seal soffit ring between footprint and overhang at fascia bottom height
        const soffitN: [number, number, number] = [plan.wallNeutral[0] * 0.72, plan.wallNeutral[1] * 0.72, plan.wallNeutral[2] * 0.72];
        const soffitP: [number, number, number] = [plan.wallPalette[0] * 0.72, plan.wallPalette[1] * 0.72, plan.wallPalette[2] * 0.72];
        const soffitTris: Triangle2D[] = [];
        for (let i = 0; i < orientedOuter.length; i += 1) {
          const f0 = orientedOuter[i];
          const f1 = orientedOuter[(i + 1) % orientedOuter.length];
          const o0 = overhang[i];
          const o1 = overhang[(i + 1) % overhang.length];
          soffitTris.push({ a: f0, b: f1, c: o1 }, { a: f0, b: o1, c: o0 });
        }
        const finalSoffit = plan.pitchedKind === 'gable'
          ? splitTrianglesByLine(soffitTris, toV, false)
          : soffitTris;
        for (const tri of finalSoffit) {
          emitOriented3DTriangle(
            acc,
            tri.a.x, roofHeightAt(tri.a) - EAVE_FASCIA_M, -tri.a.y,
            tri.b.x, roofHeightAt(tri.b) - EAVE_FASCIA_M, -tri.b.y,
            tri.c.x, roofHeightAt(tri.c) - EAVE_FASCIA_M, -tri.c.y,
            false,
            soffitN, soffitP, soffitN, soffitP, soffitN, soffitP,
          );
        }
      }
    }
  }

  if (actualRoofType === 'flatParapet') {
    const flatSpatial = valueNoise2D(obb.centerX, obb.centerY, ROOF_COHERENCE_CELL_M, 17);
    const flatRoll = clamp(0.68 * flatSpatial + 0.32 * flatRng(), 0, 0.999999);
    const flatKind = pickWeightedAt(flatRoll, FLAT_ROOF_WEIGHTS);
    const flatHexList = ROOF_HEX_PALETTE[flatKind];
    const flatHex = flatHexList[Math.floor(flatRng() * flatHexList.length)];
    const flatBright = 0.88 + flatRng() * 0.20;
    const flatPalette = hexToLinear(flatHex, flatBright, ROOF_SATURATION_SCALE);
    appendFlatParapetPolygon(
      acc, orientedOuter, orientedHoles, obb, plan.wallHeight,
      plan.wallNeutral, plan.wallPalette, plan.roofNeutral, flatPalette, facadeInfo,
    );
  }

  if (roofs) {
    roofs.push({
      buildingId,
      blockId,
      outerRing: orientedOuter,
      holes: orientedHoles,
      obb,
      roofType: actualRoofType,
      wallHeight: plan.wallHeight,
      pitchSlope: plan.pitchSlope,
      monoSign: plan.monoSign,
    });
  }

  if (stats && recordPrimaryStats) {
    stats.storeys[plan.storeys] += 1;
    stats.roofTypes[actualRoofType] += 1;
  }
  return true;
}

function appendFeature(
  acc: GeometryAccumulator,
  feature: BuildingFeature,
  centroid: [number, number],
  blockId: string,
  roofs?: BuildingRoofRecord[],
  stats?: BuildingGeometryStats,
): boolean {
  const polygons = extractPolygons(feature.geometry);
  if (!polygons.length) return false;
  let rendered = false;
  for (let i = 0; i < polygons.length; i += 1) {
    if (appendPolygon(acc, polygons[i], centroid, feature, blockId, roofs, stats, i === 0)) {
      rendered = true;
    }
  }
  return rendered;
}

function finalizeGeometry(acc: GeometryAccumulator, initialPaletteMode = false): BufferGeometry {
  const geometry = new BufferGeometry();
  const neutralColors = new Float32Array(acc.neutralColors);
  const paletteColors = new Float32Array(acc.paletteColors);
  const initialColors = new Float32Array(initialPaletteMode ? paletteColors : neutralColors);

  geometry.setAttribute('position', new BufferAttribute(new Float32Array(acc.positions), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(acc.normals), 3));
  geometry.setAttribute('color', new BufferAttribute(initialColors, 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(acc.uvs), 2));
  geometry.setAttribute('aFacadeMeta', new BufferAttribute(new Float32Array(acc.facadeMeta), 3));

  const userData: DualColorBuffers = { neutralColors, paletteColors };
  geometry.userData.dualColors = userData;

  const vertexCount = acc.positions.length / 3;
  const indexArray = vertexCount > 65535 ? new Uint32Array(acc.indices) : new Uint16Array(acc.indices);
  geometry.setIndex(new BufferAttribute(indexArray, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

export function applyGeometryColorPalette(geometry: BufferGeometry, usePalette: boolean): void {
  const dual = geometry.userData.dualColors as DualColorBuffers | undefined;
  const colorAttr = geometry.getAttribute('color');
  if (!dual || !(colorAttr instanceof BufferAttribute)) return;
  const src = usePalette ? dual.paletteColors : dual.neutralColors;
  const dst = colorAttr.array as Float32Array;
  if (dst.length === src.length) {
    dst.set(src);
    colorAttr.needsUpdate = true;
  }
}

export function buildBuildingGeometries(
  features: readonly BuildingFeature[],
  centroidOverride?: [number, number],
  initialPaletteMode = false,
): BuildingBlockMeshes {
  const centroid = centroidOverride ?? computeStudyCentroid(features);
  const accumulators = new Map<string, GeometryAccumulator>();
  const stats: BuildingGeometryStats = {
    storeys: { 1: 0, 2: 0, 3: 0 },
    roofTypes: { gable: 0, mono: 0, flatParapet: 0 },
    roofTriangles: 0,
    wallTriangles: 0,
  };
  const skippedIds: string[] = [];
  const roofs: BuildingRoofRecord[] = [];

  for (const feature of features) {
    const rawBlockId = feature.properties?.block_id;
    const blockId = typeof rawBlockId === 'string' && rawBlockId.length > 0 ? rawBlockId : UNASSIGNED_BLOCK_ID;
    let acc = accumulators.get(blockId);
    if (!acc) {
      acc = createAccumulator();
      accumulators.set(blockId, acc);
    }
    const ok = appendFeature(acc, feature, centroid, blockId, roofs, stats);
    if (!ok) {
      skippedIds.push(String(feature.properties?.building_id ?? 'unknown'));
    }
  }

  const blocks = new Map<string, BufferGeometry>();
  let totalTriangles = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let maxY = 0;
  for (const [blockId, acc] of accumulators) {
    if (!acc.indices.length) continue;
    totalTriangles += acc.indices.length / 3;
    stats.roofTriangles += acc.roofTriangles;
    stats.wallTriangles += acc.wallTriangles;
    const geom = finalizeGeometry(acc, initialPaletteMode);
    if (geom.boundingBox) {
      minX = Math.min(minX, geom.boundingBox.min.x);
      maxX = Math.max(maxX, geom.boundingBox.max.x);
      minZ = Math.min(minZ, geom.boundingBox.min.z);
      maxZ = Math.max(maxZ, geom.boundingBox.max.z);
      maxY = Math.max(maxY, geom.boundingBox.max.y);
    }
    blocks.set(blockId, geom);
  }

  const boundsMeters: BuildingBoundsMeters = Number.isFinite(minX)
    ? { minX, maxX, minZ, maxZ, maxY }
    : { minX: -100, maxX: 100, minZ: -100, maxZ: 100, maxY: 12 };

  return { centroid, blocks, totalTriangles, buildingCount: features.length, boundsMeters, skippedIds, roofs, stats };
}

export function buildMergedBuildingGeometry(
  features: readonly BuildingFeature[],
  centroidOverride?: [number, number],
  initialPaletteMode = false,
): BufferGeometry {
  const centroid = centroidOverride ?? computeStudyCentroid(features);
  const acc = createAccumulator();
  for (const feature of features) {
    const rawBlockId = feature.properties?.block_id;
    const blockId = typeof rawBlockId === 'string' && rawBlockId.length > 0 ? rawBlockId : UNASSIGNED_BLOCK_ID;
    appendFeature(acc, feature, centroid, blockId);
  }
  return finalizeGeometry(acc, initialPaletteMode);
}
