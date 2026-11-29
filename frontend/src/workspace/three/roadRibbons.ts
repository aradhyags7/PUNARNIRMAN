import { BufferAttribute, BufferGeometry, Color } from 'three';
import { projectLonLatToMeters } from './buildingGeometry';

export const ROAD_WIDTH_SOURCE_PROPERTY = 'highway';
export const DEFAULT_ROAD_WIDTH_M = 4.0;
export const ROAD_RIBBON_Y_M = 0.01;
export const ROAD_FREE_END_FADE_M = 3.0;
const MITER_LIMIT = 1.75;
const CAP_SEGMENTS = 8;
const EDGE_LINE_RATIO = 0.82;
const INNER_SHADE = 1.0;
const SHOULDER_SHADE = 0.94;
const EDGE_LINE_SHADE = 1.11;

export const ROAD_WIDTHS_M: Record<string, number> = {
  secondary: 9.0,
  residential: 5.5,
  living_street: 4.0,
  pedestrian: 3.2,
  footway: 2.0,
};

export interface RoadFeature {
  geometry: unknown;
  properties: Record<string, unknown> | null;
}

export interface RoadRibbonsResult {
  geometry: BufferGeometry;
  roadCount: number;
  segmentCount: number;
  triangleCount: number;
  freeEndCount: number;
  junctionEndCount: number;
}

interface PtXZ {
  x: number;
  z: number;
}

interface SamplePt {
  x: number;
  z: number;
  alpha: number;
}

interface CrossSection {
  leftOuter: PtXZ;
  leftInner: PtXZ;
  center: PtXZ;
  rightInner: PtXZ;
  rightOuter: PtXZ;
  alpha: number;
}

interface RibbonAccumulator {
  positions: number[];
  normals: number[];
  colors: number[];
  indices: number[];
}

const tempColor = new Color('#9ca0a6');
const BASE_ASPHALT_LINEAR: readonly [number, number, number] = [tempColor.r, tempColor.g, tempColor.b];

export function resolveRoadWidthMeters(properties: Record<string, unknown> | null): number {
  const highway = properties?.[ROAD_WIDTH_SOURCE_PROPERTY];
  if (typeof highway === 'string' && highway in ROAD_WIDTHS_M) {
    return ROAD_WIDTHS_M[highway];
  }
  return DEFAULT_ROAD_WIDTH_M;
}

function extractLineStrings(geometry: unknown): number[][][] {
  if (!geometry || typeof geometry !== 'object') return [];
  const candidate = geometry as { type?: unknown; coordinates?: unknown };
  if (candidate.type === 'LineString' && Array.isArray(candidate.coordinates)) {
    return [candidate.coordinates as number[][]];
  }
  if (candidate.type === 'MultiLineString' && Array.isArray(candidate.coordinates)) {
    return candidate.coordinates as number[][][];
  }
  return [];
}

function projectPolyline(rawCoords: readonly number[][], centroid: [number, number]): PtXZ[] {
  const pts: PtXZ[] = [];
  for (const coord of rawCoords) {
    if (!Array.isArray(coord) || coord.length < 2) continue;
    const [lon, lat] = coord;
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    const projected = projectLonLatToMeters(lon, lat, centroid);
    const pt = { x: projected.x, z: -projected.y };
    const prev = pts[pts.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.z - prev.z) > 1e-4) {
      pts.push(pt);
    }
  }
  return pts;
}

function pointToSegmentDistXZ(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const abx = bx - ax;
  const abz = bz - az;
  const len2 = abx * abx + abz * abz;
  let t = len2 > 1e-10 ? ((px - ax) * abx + (pz - az) * abz) / len2 : 0;
  t = Math.min(1, Math.max(0, t));
  return Math.hypot(px - (ax + abx * t), pz - (az + abz * t));
}

function isEndpointJunction(
  endpoint: PtXZ,
  halfWidth: number,
  ownIndex: number,
  allPolylines: readonly { pts: PtXZ[]; halfWidth: number }[],
): boolean {
  for (let i = 0; i < allPolylines.length; i += 1) {
    if (i === ownIndex) continue;
    const other = allPolylines[i];
    const threshold = halfWidth + other.halfWidth + 1.25;
    for (let j = 0; j + 1 < other.pts.length; j += 1) {
      const d = pointToSegmentDistXZ(
        endpoint.x,
        endpoint.z,
        other.pts[j].x,
        other.pts[j].z,
        other.pts[j + 1].x,
        other.pts[j + 1].z,
      );
      if (d <= threshold) return true;
    }
  }
  return false;
}

function insertFadeSplits(
  pts: readonly PtXZ[],
  startFree: boolean,
  endFree: boolean,
): SamplePt[] {
  const cumS: number[] = [0];
  for (let i = 0; i + 1 < pts.length; i += 1) {
    cumS.push(cumS[i] + Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z));
  }
  const totalLen = cumS[cumS.length - 1];
  const cutSet = new Set<number>(cumS);
  if (startFree && totalLen > ROAD_FREE_END_FADE_M + 0.1) cutSet.add(ROAD_FREE_END_FADE_M);
  if (endFree && totalLen > ROAD_FREE_END_FADE_M + 0.1) cutSet.add(totalLen - ROAD_FREE_END_FADE_M);

  const sortedS = [...cutSet].sort((a, b) => a - b);
  const out: SamplePt[] = [];

  for (const s of sortedS) {
    // Locate segment for s
    let segIdx = 0;
    while (segIdx + 1 < cumS.length && cumS[segIdx + 1] < s - 1e-6) {
      segIdx += 1;
    }
    const s0 = cumS[segIdx];
    const s1 = cumS[Math.min(segIdx + 1, cumS.length - 1)];
    const segLen = Math.max(1e-6, s1 - s0);
    const t = Math.min(1, Math.max(0, (s - s0) / segLen));
    const p0 = pts[segIdx];
    const p1 = pts[Math.min(segIdx + 1, pts.length - 1)];
    const x = p0.x + (p1.x - p0.x) * t;
    const z = p0.z + (p1.z - p0.z) * t;

    const dStart = startFree ? s : Infinity;
    const dEnd = endFree ? totalLen - s : Infinity;
    const dMin = Math.min(dStart, dEnd);
    const alpha = dMin >= ROAD_FREE_END_FADE_M
      ? 1.0
      : Math.max(0, Math.min(1, dMin / ROAD_FREE_END_FADE_M));

    const prev = out[out.length - 1];
    if (!prev || Math.hypot(x - prev.x, z - prev.z) > 1e-4) {
      out.push({ x, z, alpha });
    }
  }
  return out;
}

function pushRibbonVertex(acc: RibbonAccumulator, p: PtXZ, shade: number, alpha: number): number {
  const index = acc.positions.length / 3;
  acc.positions.push(p.x, ROAD_RIBBON_Y_M, p.z);
  acc.normals.push(0, 1, 0);
  acc.colors.push(
    BASE_ASPHALT_LINEAR[0] * shade,
    BASE_ASPHALT_LINEAR[1] * shade,
    BASE_ASPHALT_LINEAR[2] * shade,
    alpha,
  );
  return index;
}

function pushUpwardTriangle(
  acc: RibbonAccumulator,
  a: PtXZ, shadeA: number, alphaA: number,
  b: PtXZ, shadeB: number, alphaB: number,
  c: PtXZ, shadeC: number, alphaC: number,
): void {
  const ux = b.x - a.x;
  const uz = b.z - a.z;
  const vx = c.x - a.x;
  const vz = c.z - a.z;
  const ny = uz * vx - ux * vz;
  if (!Number.isFinite(ny) || Math.abs(ny) < 1e-7) return;

  const i0 = pushRibbonVertex(acc, a, shadeA, alphaA);
  if (ny >= 0) {
    const i1 = pushRibbonVertex(acc, b, shadeB, alphaB);
    const i2 = pushRibbonVertex(acc, c, shadeC, alphaC);
    acc.indices.push(i0, i1, i2);
  } else {
    const i1 = pushRibbonVertex(acc, c, shadeC, alphaC);
    const i2 = pushRibbonVertex(acc, b, shadeB, alphaB);
    acc.indices.push(i0, i1, i2);
  }
}

function emitStripQuad(
  acc: RibbonAccumulator,
  a0: PtXZ, shadeA0: number, alpha0: number,
  b0: PtXZ, shadeB0: number,
  a1: PtXZ, shadeA1: number, alpha1: number,
  b1: PtXZ, shadeB1: number,
): void {
  pushUpwardTriangle(acc, a0, shadeA0, alpha0, b0, shadeB0, alpha0, b1, shadeB1, alpha1);
  pushUpwardTriangle(acc, a0, shadeA0, alpha0, b1, shadeB1, alpha1, a1, shadeA1, alpha1);
}

function emitSectionQuad(acc: RibbonAccumulator, s: CrossSection, e: CrossSection): void {
  emitStripQuad(acc, s.leftOuter, EDGE_LINE_SHADE, s.alpha, s.leftInner, SHOULDER_SHADE, e.leftOuter, EDGE_LINE_SHADE, e.alpha, e.leftInner, SHOULDER_SHADE);
  emitStripQuad(acc, s.leftInner, SHOULDER_SHADE, s.alpha, s.center, INNER_SHADE, e.leftInner, SHOULDER_SHADE, e.alpha, e.center, INNER_SHADE);
  emitStripQuad(acc, s.center, INNER_SHADE, s.alpha, s.rightInner, SHOULDER_SHADE, e.center, INNER_SHADE, e.alpha, e.rightInner, SHOULDER_SHADE);
  emitStripQuad(acc, s.rightInner, SHOULDER_SHADE, s.alpha, s.rightOuter, EDGE_LINE_SHADE, e.rightInner, SHOULDER_SHADE, e.alpha, e.rightOuter, EDGE_LINE_SHADE);
}

function emitRoundedCap(
  acc: RibbonAccumulator,
  center: PtXZ,
  normal: PtXZ,
  outwardDir: PtXZ,
  halfWidth: number,
  centerAlpha: number,
  edgeAlpha: number,
): void {
  const startAngle = Math.atan2(normal.z, normal.x);
  const crossDir = normal.x * outwardDir.z - normal.z * outwardDir.x;
  const sweepSign = crossDir >= 0 ? 1 : -1;
  const innerRadius = halfWidth * EDGE_LINE_RATIO;

  for (let i = 0; i < CAP_SEGMENTS; i += 1) {
    const a0 = startAngle + sweepSign * (i / CAP_SEGMENTS) * Math.PI;
    const a1 = startAngle + sweepSign * ((i + 1) / CAP_SEGMENTS) * Math.PI;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);

    const p0In = { x: center.x + c0 * innerRadius, z: center.z + s0 * innerRadius };
    const p1In = { x: center.x + c1 * innerRadius, z: center.z + s1 * innerRadius };
    const p0Out = { x: center.x + c0 * halfWidth, z: center.z + s0 * halfWidth };
    const p1Out = { x: center.x + c1 * halfWidth, z: center.z + s1 * halfWidth };

    pushUpwardTriangle(acc, center, INNER_SHADE, centerAlpha, p0In, SHOULDER_SHADE, edgeAlpha, p1In, SHOULDER_SHADE, edgeAlpha);
    pushUpwardTriangle(acc, p0In, SHOULDER_SHADE, edgeAlpha, p0Out, EDGE_LINE_SHADE, edgeAlpha, p1Out, EDGE_LINE_SHADE, edgeAlpha);
    pushUpwardTriangle(acc, p0In, SHOULDER_SHADE, edgeAlpha, p1Out, EDGE_LINE_SHADE, edgeAlpha, p1In, SHOULDER_SHADE, edgeAlpha);
  }
}

function emitBevelFan(
  acc: RibbonAccumulator,
  center: PtXZ,
  dirA: PtXZ,
  dirB: PtXZ,
  halfWidth: number,
  alpha: number,
): void {
  const midX = dirA.x + dirB.x;
  const midZ = dirA.z + dirB.z;
  const midLen = Math.hypot(midX, midZ);
  const outerA = { x: center.x + dirA.x * halfWidth, z: center.z + dirA.z * halfWidth };
  const outerB = { x: center.x + dirB.x * halfWidth, z: center.z + dirB.z * halfWidth };

  if (midLen > 1e-5) {
    const midDir = { x: midX / midLen, z: midZ / midLen };
    const outerMid = { x: center.x + midDir.x * halfWidth, z: center.z + midDir.z * halfWidth };
    pushUpwardTriangle(acc, center, INNER_SHADE, alpha, outerA, EDGE_LINE_SHADE, alpha, outerMid, EDGE_LINE_SHADE, alpha);
    pushUpwardTriangle(acc, center, INNER_SHADE, alpha, outerMid, EDGE_LINE_SHADE, alpha, outerB, EDGE_LINE_SHADE, alpha);
  } else {
    pushUpwardTriangle(acc, center, INNER_SHADE, alpha, outerA, EDGE_LINE_SHADE, alpha, outerB, EDGE_LINE_SHADE, alpha);
  }
}

function makeSection(center: SamplePt, normal: PtXZ, dist: number): CrossSection {
  const inner = dist * EDGE_LINE_RATIO;
  return {
    leftOuter: { x: center.x + normal.x * dist, z: center.z + normal.z * dist },
    leftInner: { x: center.x + normal.x * inner, z: center.z + normal.z * inner },
    center: { x: center.x, z: center.z },
    rightInner: { x: center.x - normal.x * inner, z: center.z - normal.z * inner },
    rightOuter: { x: center.x - normal.x * dist, z: center.z - normal.z * dist },
    alpha: center.alpha,
  };
}

function appendPolylineRibbon(
  acc: RibbonAccumulator,
  rawPts: readonly PtXZ[],
  widthMeters: number,
  startFree: boolean,
  endFree: boolean,
): number {
  if (rawPts.length < 2) return 0;
  const pts = insertFadeSplits(rawPts, startFree, endFree);
  if (pts.length < 2) return 0;

  const hw = widthMeters * 0.5;
  const segCount = pts.length - 1;
  const segTangents: PtXZ[] = [];
  const segNormals: PtXZ[] = [];

  for (let i = 0; i < segCount; i += 1) {
    const dx = pts[i + 1].x - pts[i].x;
    const dz = pts[i + 1].z - pts[i].z;
    const len = Math.hypot(dx, dz) || 1;
    segTangents.push({ x: dx / len, z: dz / len });
    segNormals.push({ x: dz / len, z: -dx / len });
  }

  let currentStart = makeSection(pts[0], segNormals[0], hw);
  const startOut = { x: -segTangents[0].x, z: -segTangents[0].z };
  emitRoundedCap(acc, pts[0], segNormals[0], startOut, hw, pts[0].alpha, startFree ? 0 : pts[0].alpha);

  for (let i = 0; i < segCount; i += 1) {
    if (i === segCount - 1) {
      const finalEnd = makeSection(pts[segCount], segNormals[i], hw);
      emitSectionQuad(acc, currentStart, finalEnd);
      emitRoundedCap(
        acc,
        pts[segCount],
        segNormals[i],
        segTangents[i],
        hw,
        pts[segCount].alpha,
        endFree ? 0 : pts[segCount].alpha,
      );
      break;
    }

    const n0 = segNormals[i];
    const n1 = segNormals[i + 1];
    const vertex = pts[i + 1];
    const dot = n0.x * n1.x + n0.z * n1.z;
    const mx = n0.x + n1.x;
    const mz = n0.z + n1.z;
    const mLen = Math.hypot(mx, mz);
    const cosHalf = Math.sqrt(Math.max(0.01, (1 + dot) * 0.5));
    const miterDist = hw / cosHalf;

    if (mLen > 1e-5 && dot > -0.35 && miterDist <= hw * MITER_LIMIT) {
      const miterNormal = { x: mx / mLen, z: mz / mLen };
      const miterSection = makeSection(vertex, miterNormal, miterDist);
      emitSectionQuad(acc, currentStart, miterSection);
      currentStart = miterSection;
    } else {
      const prevEnd = makeSection(vertex, n0, hw);
      const nextStart = makeSection(vertex, n1, hw);
      emitSectionQuad(acc, currentStart, prevEnd);

      const crossTurn = segTangents[i].x * segTangents[i + 1].z - segTangents[i].z * segTangents[i + 1].x;
      if (crossTurn > 0) {
        emitBevelFan(acc, vertex, n0, n1, hw, vertex.alpha);
      } else {
        emitBevelFan(acc, vertex, { x: -n0.x, z: -n0.z }, { x: -n1.x, z: -n1.z }, hw, vertex.alpha);
      }
      currentStart = nextStart;
    }
  }

  return segCount;
}

export function buildRoadRibbonsGeometry(
  features: readonly RoadFeature[],
  centroid: [number, number],
): RoadRibbonsResult {
  const polylines: Array<{ pts: PtXZ[]; halfWidth: number; widthM: number }> = [];
  let roadCount = 0;

  for (const feature of features) {
    const lines = extractLineStrings(feature.geometry);
    if (!lines.length) continue;
    const widthM = resolveRoadWidthMeters(feature.properties);
    roadCount += 1;
    for (const rawLine of lines) {
      const pts = projectPolyline(rawLine, centroid);
      if (pts.length >= 2) {
        polylines.push({ pts, halfWidth: widthM * 0.5, widthM });
      }
    }
  }

  const acc: RibbonAccumulator = { positions: [], normals: [], colors: [], indices: [] };
  let segmentCount = 0;
  let freeEndCount = 0;
  let junctionEndCount = 0;

  for (let i = 0; i < polylines.length; i += 1) {
    const { pts, halfWidth, widthM } = polylines[i];
    const startPt = pts[0];
    const endPt = pts[pts.length - 1];
    const closed = Math.hypot(startPt.x - endPt.x, startPt.z - endPt.z) < 0.8;

    const startJunction = closed || isEndpointJunction(startPt, halfWidth, i, polylines);
    const endJunction = closed || isEndpointJunction(endPt, halfWidth, i, polylines);

    if (!closed) {
      if (startJunction) junctionEndCount += 1;
      else freeEndCount += 1;
      if (endJunction) junctionEndCount += 1;
      else freeEndCount += 1;
    }

    segmentCount += appendPolylineRibbon(acc, pts, widthM, !startJunction, !endJunction);
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(acc.positions), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(acc.normals), 3));
  geometry.setAttribute('color', new BufferAttribute(new Float32Array(acc.colors), 4));

  const vertexCount = acc.positions.length / 3;
  const indexArray = vertexCount > 65535 ? new Uint32Array(acc.indices) : new Uint16Array(acc.indices);
  geometry.setIndex(new BufferAttribute(indexArray, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  return {
    geometry,
    roadCount,
    segmentCount,
    triangleCount: Math.floor(acc.indices.length / 3),
    freeEndCount,
    junctionEndCount,
  };
}
