import { BufferAttribute, BufferGeometry, Color } from 'three';
import {
  cleanProjectedRing, computeMinimumAreaOBB, extractPolygons, isSimplePolygon,
  minEdgeDistanceMeters, offsetPolygonCCW, pointInPolygon2D, signedArea,
  triangulateRings2D, type OBB, type Point2D,
} from './buildingGeometry';
import {
  TOWER_FLOOR_HEIGHT_M, TOWER_PALETTE_AFTER, TOWER_PARAPET_HEIGHT_M,
  TOWER_PARAPET_WIDTH_M, TOWER_PLANT_HEIGHT_M, TOWER_PODIUM_FLOORS,
  TOWER_SETBACK_INSET_M, TOWER_SETBACK_MIN_AREA_RATIO, TOWER_SLAB_LIP_DEPTH_M,
  TOWER_SLAB_LIP_HEIGHT_M,
} from './config';
import { hashString } from './rng';

export interface ProposedTowerFeature {
  geometry: unknown;
  properties: Record<string, unknown> | object | null;
}

export interface RoadSegmentXZ {
  ax: number;
  az: number;
  bx: number;
  bz: number;
}

export type TowerConstructionState = 'pending' | 'active' | 'completed';

export interface TowerRevealState {
  visible: boolean;
  state: TowerConstructionState;
  progress01: number;
  solidHeight: number;
  revealHeight: number;
  activeFloorIndex: number;
  usesPodiumFrame: boolean;
}

export interface BuiltTowerResult {
  buildingId: string;
  blockId: string;
  geometryId: string;
  configuredHeightM: number;
  floors: number;
  podiumFloors: number;
  builtHeight: number;
  totalTopY: number;
  heightDeltaM: number;
  usedSetback: boolean;
  skippedSetback: boolean;
  accentHex: string;
  outerRing: Point2D[];
  obb: OBB;
  solidGeometry: BufferGeometry;
  podiumFrameGeometry: BufferGeometry;
  upperFrameGeometry: BufferGeometry;
  boundsMeters: { minX: number; maxX: number; minZ: number; maxZ: number; maxY: number };
}

interface TowerAcc {
  positions: number[];
  normals: number[];
  colors: number[];
  uvs: number[];
  facadeMeta: number[];
  indices: number[];
}

const CONCRETE_WALL_COLOR = new Color(TOWER_PALETTE_AFTER.concrete);
const CONCRETE_SLAB_COLOR = new Color(TOWER_PALETTE_AFTER.slabLip);
const CONCRETE_CAP_COLOR = new Color('#e6e2d8');
const LOBBY_PORTAL_COLOR = new Color('#363c43');
const FRAME_COLUMN_HALF_M = 0.14;
const FRAME_BEAM_DEPTH_M = 0.28;
const FRAME_BEAM_INSET_M = 0.34;

function createTowerAcc(): TowerAcc {
  return { positions: [], normals: [], colors: [], uvs: [], facadeMeta: [], indices: [] };
}

function pushTowerVertex(
  acc: TowerAcc,
  x: number, y: number, z: number,
  nx: number, ny: number, nz: number,
  color: Color, shade: number,
  u = -1, v = -1, seed = 0, edgeLen = 0, totalH = 0,
): number {
  const idx = acc.positions.length / 3;
  acc.positions.push(x, y, z);
  acc.normals.push(nx, ny, nz);
  acc.colors.push(color.r * shade, color.g * shade, color.b * shade);
  acc.uvs.push(u, v);
  acc.facadeMeta.push(seed, edgeLen, totalH);
  return idx;
}

function emitRingWalls(
  acc: TowerAcc,
  ring: readonly Point2D[],
  bottomY: number,
  topY: number,
  color: Color,
  inward: boolean,
  withCurtainUvs: boolean,
  seed01: number,
  builtHeight: number,
  shadeBottom = 0.94,
  shadeTop = 1.0,
): void {
  const n = ring.length;
  for (let i = 0; i < n; i += 1) {
    const p0 = ring[i];
    const p1 = ring[(i + 1) % n];
    const dx = p1.x - p0.x;
    const dz = p0.y - p1.y;
    const len = Math.hypot(dx, dz);
    if (len < 1e-5) continue;

    const sign = inward ? -1 : 1;
    const nx = (-dz / len) * sign;
    const nz = (dx / len) * sign;

    const u0 = withCurtainUvs ? 0 : -1;
    const u1 = withCurtainUvs ? len : -1;
    const vB = withCurtainUvs ? bottomY : -1;
    const vT = withCurtainUvs ? topY : -1;
    const edgeLen = withCurtainUvs ? len : 0;
    const totalH = withCurtainUvs ? builtHeight : 0;

    const v0 = pushTowerVertex(acc, p0.x, bottomY, -p0.y, nx, 0, nz, color, shadeBottom, u0, vB, seed01, edgeLen, totalH);
    const v1 = pushTowerVertex(acc, p1.x, bottomY, -p1.y, nx, 0, nz, color, shadeBottom, u1, vB, seed01, edgeLen, totalH);
    const v2 = pushTowerVertex(acc, p1.x, topY, -p1.y, nx, 0, nz, color, shadeTop, u1, vT, seed01, edgeLen, totalH);
    const v3 = pushTowerVertex(acc, p0.x, topY, -p0.y, nx, 0, nz, color, shadeTop, u0, vT, seed01, edgeLen, totalH);

    if (inward) {
      acc.indices.push(v0, v3, v2, v0, v2, v1);
    } else {
      acc.indices.push(v0, v1, v2, v0, v2, v3);
    }
  }
}

function emitHorizontalCap(
  acc: TowerAcc,
  outer: readonly Point2D[],
  holes: readonly Point2D[][],
  y: number,
  upward: boolean,
  color: Color,
  shade = 1.0,
): void {
  const tris = triangulateRings2D(outer, holes);
  const ny = upward ? 1 : -1;
  for (const tri of tris) {
    const ux = tri.b.x - tri.a.x;
    const uy = tri.b.y - tri.a.y;
    const vx = tri.c.x - tri.a.x;
    const vy = tri.c.y - tri.a.y;
    // In XZ plane with z = -y, CCW (ux*vy - uy*vx > 0) gives upward normal +Y for (a, b, c)
    const cross = ux * vy - uy * vx;
    const ccw = cross > 0;
    const flip = upward ? !ccw : ccw;

    const p1 = flip ? tri.c : tri.b;
    const p2 = flip ? tri.b : tri.c;

    const v0 = pushTowerVertex(acc, tri.a.x, y, -tri.a.y, 0, ny, 0, color, shade);
    const v1 = pushTowerVertex(acc, p1.x, y, -p1.y, 0, ny, 0, color, shade);
    const v2 = pushTowerVertex(acc, p2.x, y, -p2.y, 0, ny, 0, color, shade);
    acc.indices.push(v0, v1, v2);
  }
}

function emitEdgeStripQuadRing(
  acc: TowerAcc,
  innerRing: readonly Point2D[],
  outerRing: readonly Point2D[],
  y: number,
  upward: boolean,
  color: Color,
  shade = 1.0,
): void {
  const n = Math.min(innerRing.length, outerRing.length);
  const ny = upward ? 1 : -1;
  for (let i = 0; i < n; i += 1) {
    const a0 = innerRing[i];
    const a1 = innerRing[(i + 1) % n];
    const b0 = outerRing[i];
    const b1 = outerRing[(i + 1) % n];

    const v0 = pushTowerVertex(acc, a0.x, y, -a0.y, 0, ny, 0, color, shade);
    const v1 = pushTowerVertex(acc, a1.x, y, -a1.y, 0, ny, 0, color, shade);
    const v2 = pushTowerVertex(acc, b1.x, y, -b1.y, 0, ny, 0, color, shade);
    const v3 = pushTowerVertex(acc, b0.x, y, -b0.y, 0, ny, 0, color, shade);

    if (upward) {
      acc.indices.push(v0, v2, v1, v0, v3, v2);
    } else {
      acc.indices.push(v0, v1, v2, v0, v2, v3);
    }
  }
}

function emitAxisAlignedBox(
  acc: TowerAcc,
  cx: number,
  cz: number,
  ux: number,
  uz: number,
  halfU: number,
  halfV: number,
  yBottom: number,
  yTop: number,
  color: Color,
  shade = 0.96,
  uvSentinel = -1,
): void {
  const vx = -uz;
  const vz = ux;
  const cornersXZ = [
    { x: cx - ux * halfU - vx * halfV, z: cz - uz * halfU - vz * halfV },
    { x: cx + ux * halfU - vx * halfV, z: cz + uz * halfU - vz * halfV },
    { x: cx + ux * halfU + vx * halfV, z: cz + uz * halfU + vz * halfV },
    { x: cx - ux * halfU + vx * halfV, z: cz - uz * halfU + vz * halfV },
  ];

  // Side quads (CCW in XZ looking down -> outward normals)
  for (let i = 0; i < 4; i += 1) {
    const p0 = cornersXZ[i];
    const p1 = cornersXZ[(i + 1) % 4];
    const dx = p1.x - p0.x;
    const dz = p1.z - p0.z;
    const len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len;
    const nz = dx / len;
    const v0 = pushTowerVertex(acc, p0.x, yBottom, p0.z, nx, 0, nz, color, shade * 0.95, uvSentinel, uvSentinel);
    const v1 = pushTowerVertex(acc, p1.x, yBottom, p1.z, nx, 0, nz, color, shade * 0.95, uvSentinel, uvSentinel);
    const v2 = pushTowerVertex(acc, p1.x, yTop, p1.z, nx, 0, nz, color, shade, uvSentinel, uvSentinel);
    const v3 = pushTowerVertex(acc, p0.x, yTop, p0.z, nx, 0, nz, color, shade, uvSentinel, uvSentinel);
    acc.indices.push(v0, v1, v2, v0, v2, v3);
  }

  // Top face
  const t0 = pushTowerVertex(acc, cornersXZ[0].x, yTop, cornersXZ[0].z, 0, 1, 0, color, shade, uvSentinel, uvSentinel);
  const t1 = pushTowerVertex(acc, cornersXZ[1].x, yTop, cornersXZ[1].z, 0, 1, 0, color, shade, uvSentinel, uvSentinel);
  const t2 = pushTowerVertex(acc, cornersXZ[2].x, yTop, cornersXZ[2].z, 0, 1, 0, color, shade, uvSentinel, uvSentinel);
  const t3 = pushTowerVertex(acc, cornersXZ[3].x, yTop, cornersXZ[3].z, 0, 1, 0, color, shade, uvSentinel, uvSentinel);
  acc.indices.push(t0, t2, t1, t0, t3, t2);
}

function distPointToSegXZ(px: number, pz: number, seg: RoadSegmentXZ): number {
  const abx = seg.bx - seg.ax;
  const abz = seg.bz - seg.az;
  const len2 = abx * abx + abz * abz;
  const t = len2 > 1e-10 ? Math.min(1, Math.max(0, ((px - seg.ax) * abx + (pz - seg.az) * abz) / len2)) : 0;
  return Math.hypot(px - (seg.ax + abx * t), pz - (seg.az + abz * t));
}

function selectEntranceEdge(
  outerRing: readonly Point2D[],
  roadSegmentsXZ?: readonly RoadSegmentXZ[],
): { p0: Point2D; p1: Point2D; len: number } | null {
  let best: { p0: Point2D; p1: Point2D; len: number } | null = null;
  let bestScore = -Infinity;

  for (let i = 0; i < outerRing.length; i += 1) {
    const p0 = outerRing[i];
    const p1 = outerRing[(i + 1) % outerRing.length];
    const len = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    if (len < 2.2) continue;

    let streetBonus = 0;
    if (roadSegmentsXZ && roadSegmentsXZ.length > 0) {
      const mx = (p0.x + p1.x) * 0.5;
      const mz = -((p0.y + p1.y) * 0.5);
      let minRoad = Infinity;
      for (const seg of roadSegmentsXZ) {
        const d = distPointToSegXZ(mx, mz, seg);
        if (d < minRoad) minRoad = d;
      }
      if (minRoad < 36) {
        streetBonus = (36 - minRoad) * 0.35;
      }
    }
    const score = len + streetBonus;
    if (score > bestScore) {
      bestScore = score;
      best = { p0, p1, len };
    }
  }
  return best;
}

function finalizeTowerAcc(acc: TowerAcc): BufferGeometry {
  const geom = new BufferGeometry();
  const vertexCount = acc.positions.length / 3;
  geom.setAttribute('position', new BufferAttribute(new Float32Array(acc.positions), 3));
  geom.setAttribute('normal', new BufferAttribute(new Float32Array(acc.normals), 3));
  geom.setAttribute('color', new BufferAttribute(new Float32Array(acc.colors), 3));
  geom.setAttribute('uv', new BufferAttribute(new Float32Array(acc.uvs), 2));
  geom.setAttribute('aFacadeMeta', new BufferAttribute(new Float32Array(acc.facadeMeta), 3));
  const indexArray = vertexCount > 65535 ? new Uint32Array(acc.indices) : new Uint16Array(acc.indices);
  geom.setIndex(new BufferAttribute(indexArray, 1));
  geom.computeBoundingBox();
  geom.computeBoundingSphere();
  return geom;
}

function buildFloorFrameGeometry(ring: readonly Point2D[]): BufferGeometry {
  const acc = createTowerAcc();
  const beamBottom = TOWER_FLOOR_HEIGHT_M - FRAME_BEAM_DEPTH_M;
  const innerRing = offsetPolygonCCW(ring, -FRAME_BEAM_INSET_M);
  const colRing = offsetPolygonCCW(ring, -(FRAME_BEAM_INSET_M * 0.65)) ?? ring;

  // Perimeter spandrel beam loop at top of the active floor
  emitRingWalls(acc, ring, beamBottom, TOWER_FLOOR_HEIGHT_M, CONCRETE_SLAB_COLOR, false, false, 0, 0, 0.96, 1.0);
  if (innerRing && innerRing.length === ring.length) {
    emitRingWalls(acc, innerRing, beamBottom, TOWER_FLOOR_HEIGHT_M, CONCRETE_SLAB_COLOR, true, false, 0, 0, 0.92, 0.96);
    emitEdgeStripQuadRing(acc, innerRing, ring, TOWER_FLOOR_HEIGHT_M, true, CONCRETE_SLAB_COLOR, 1.0);
    emitEdgeStripQuadRing(acc, innerRing, ring, beamBottom, false, CONCRETE_SLAB_COLOR, 0.9);
  } else {
    emitHorizontalCap(acc, ring, [], TOWER_FLOOR_HEIGHT_M, true, CONCRETE_SLAB_COLOR, 1.0);
    emitHorizontalCap(acc, ring, [], beamBottom, false, CONCRETE_SLAB_COLOR, 0.9);
  }

  // Columns around the perimeter (every corner + ~3 m intermediate bays)
  for (let i = 0; i < colRing.length; i += 1) {
    const a = colRing[i];
    const b = colRing[(i + 1) % colRing.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const edgeLen = Math.hypot(dx, dy);
    if (edgeLen < 1e-4) continue;
    const dirX = dx / edgeLen;
    const dirZ = -dy / edgeLen;
    const bays = Math.max(1, Math.round(edgeLen / 3.2));
    for (let step = 0; step < bays; step += 1) {
      const t = step / bays;
      const px = a.x + dx * t;
      const py = a.y + dy * t;
      emitAxisAlignedBox(
        acc,
        px,
        -py,
        dirX,
        dirZ,
        FRAME_COLUMN_HALF_M,
        FRAME_COLUMN_HALF_M,
        0,
        beamBottom,
        CONCRETE_WALL_COLOR,
        0.96,
      );
    }
  }

  return finalizeTowerAcc(acc);
}

/** Computes bottom-up solid floor progress + top open-frame floor for a tower. */
export function computeTowerRevealState(
  progress01: number,
  floors: number,
  floorHeightM = TOWER_FLOOR_HEIGHT_M,
): TowerRevealState {
  const safeFloors = Math.max(1, floors);
  const podiumFloors = Math.min(TOWER_PODIUM_FLOORS, safeFloors);
  const builtHeight = safeFloors * floorHeightM;
  const fullTopY = builtHeight + TOWER_PLANT_HEIGHT_M + 0.5;
  const clamped = Number.isFinite(progress01) ? Math.min(1, Math.max(0, progress01)) : 0;

  if (clamped <= 0) {
    return {
      visible: false,
      state: 'pending',
      progress01: 0,
      solidHeight: 0,
      revealHeight: 0,
      activeFloorIndex: -1,
      usesPodiumFrame: true,
    };
  }

  if (clamped >= 1) {
    return {
      visible: true,
      state: 'completed',
      progress01: 1,
      solidHeight: fullTopY,
      revealHeight: fullTopY,
      activeFloorIndex: -1,
      usesPodiumFrame: false,
    };
  }

  const rawHeight = clamped * builtHeight;
  const completedFloors = Math.min(safeFloors - 1, Math.max(0, Math.floor(rawHeight / floorHeightM)));
  const solidHeight = completedFloors * floorHeightM;
  const minActiveReach = solidHeight + Math.min(floorHeightM, 0.85);
  const revealHeight = Math.min(builtHeight, Math.max(minActiveReach, rawHeight));

  return {
    visible: true,
    state: 'active',
    progress01: clamped,
    solidHeight,
    revealHeight,
    activeFloorIndex: completedFloors,
    usesPodiumFrame: completedFloors < podiumFloors,
  };
}

export function buildTowerGeometry(
  feature: ProposedTowerFeature,
  centroid: [number, number],
  roadSegmentsXZ?: readonly RoadSegmentXZ[],
): BuiltTowerResult | null {
  const props = (feature.properties ?? {}) as Record<string, unknown>;
  const buildingId = String(props.building_id ?? '');
  const blockId = String(props.block_id ?? '');
  const geometryId = String(props.geometry_id ?? blockId);
  if (!buildingId) return null;

  const polygons = extractPolygons(feature.geometry);
  if (!polygons.length) return null;

  const rawOuter = cleanProjectedRing(polygons[0]?.[0], centroid);
  if (rawOuter.length < 3) return null;

  const areaRaw = signedArea(rawOuter);
  if (Math.abs(areaRaw) < 1.0) return null;
  const outerRing = areaRaw < 0 ? [...rawOuter].reverse() : rawOuter;
  const origArea = Math.abs(areaRaw);
  const footprintObb = computeMinimumAreaOBB(outerRing);

  const rawHeight = typeof props.height_m === 'number' && Number.isFinite(props.height_m) && props.height_m > 0
    ? props.height_m
    : TOWER_FLOOR_HEIGHT_M;
  const floors = Math.max(1, Math.round(rawHeight / TOWER_FLOOR_HEIGHT_M));
  const podiumFloors = Math.min(TOWER_PODIUM_FLOORS, floors);
  const builtHeight = floors * TOWER_FLOOR_HEIGHT_M;
  const heightDeltaM = builtHeight - rawHeight;
  const podiumHeight = podiumFloors * TOWER_FLOOR_HEIGHT_M;

  let towerRing: Point2D[] = outerRing;
  let usedSetback = false;
  let skippedSetback = false;

  if (floors > podiumFloors) {
    const candidate = offsetPolygonCCW(outerRing, -TOWER_SETBACK_INSET_M);
    if (
      candidate !== null &&
      signedArea(candidate) >= origArea * TOWER_SETBACK_MIN_AREA_RATIO &&
      isSimplePolygon(candidate)
    ) {
      towerRing = candidate;
      usedSetback = true;
    } else {
      skippedSetback = true;
    }
  }

  const acc = createTowerAcc();
  const seedHash = hashString(buildingId);
  const seed01 = ((seedHash % 10000) / 10000);
  const accents = TOWER_PALETTE_AFTER.accents;
  const accentHex = accents[seedHash % accents.length];

  // Podium curtain walls (0 .. podiumHeight)
  emitRingWalls(acc, outerRing, 0, podiumHeight, CONCRETE_WALL_COLOR, false, true, seed01, builtHeight);

  // Podium roof terrace at podiumHeight (solid cap under upper tower if setback or multi-floor)
  if (floors > podiumFloors) {
    emitHorizontalCap(acc, outerRing, [], podiumHeight, true, CONCRETE_CAP_COLOR, 0.96);
    emitRingWalls(acc, towerRing, podiumHeight, builtHeight, CONCRETE_WALL_COLOR, false, true, seed01, builtHeight);
  }

  // Deterministic street-facing or longest podium entrance canopy & recessed lobby portal
  const entranceEdge = selectEntranceEdge(outerRing, roadSegmentsXZ);
  if (entranceEdge) {
    const { p0, p1, len } = entranceEdge;
    const dx = p1.x - p0.x;
    const dz = p0.y - p1.y;
    const tx = dx / len;
    const tz = dz / len;
    const nx = -tz;
    const nz = tx;
    const midX = (p0.x + p1.x) * 0.5;
    const midZ = -((p0.y + p1.y) * 0.5);

    const canopyHalfW = Math.min(2.1, Math.max(0.95, len * 0.24));
    const canopyOut = 0.85;
    emitAxisAlignedBox(
      acc,
      midX + nx * (canopyOut + 0.04),
      midZ + nz * (canopyOut + 0.04),
      tx,
      tz,
      canopyHalfW,
      canopyOut,
      2.92,
      3.16,
      CONCRETE_CAP_COLOR,
      0.98,
      -2.0,
    );

    const portalHalfW = canopyHalfW * 0.82;
    emitAxisAlignedBox(
      acc,
      midX + nx * 0.11,
      midZ + nz * 0.11,
      tx,
      tz,
      portalHalfW,
      0.08,
      0,
      2.92,
      LOBBY_PORTAL_COLOR,
      0.86,
      -1.0,
    );
  }

  // Per-floor slab lips (outward concrete cornice bands at every floor line 1..floors)
  const halfLip = TOWER_SLAB_LIP_HEIGHT_M * 0.5;
  for (let floorIdx = 1; floorIdx <= floors; floorIdx += 1) {
    const lipCenterY = floorIdx * TOWER_FLOOR_HEIGHT_M;
    const baseRing = floorIdx <= podiumFloors ? outerRing : towerRing;
    const expanded = offsetPolygonCCW(baseRing, TOWER_SLAB_LIP_DEPTH_M);
    if (!expanded || expanded.length !== baseRing.length) continue;
    const y0 = Math.max(0, lipCenterY - halfLip);
    const y1 = lipCenterY + halfLip;
    emitRingWalls(acc, expanded, y0, y1, CONCRETE_SLAB_COLOR, false, false, seed01, builtHeight, 0.96, 1.0);
    emitEdgeStripQuadRing(acc, baseRing, expanded, y1, true, CONCRETE_SLAB_COLOR, 1.0);
    emitEdgeStripQuadRing(acc, baseRing, expanded, y0, false, CONCRETE_SLAB_COLOR, 0.9);
  }

  // Main tower roof slab & perimeter parapet
  const roofRing = floors > podiumFloors ? towerRing : outerRing;
  emitHorizontalCap(acc, roofRing, [], builtHeight, true, CONCRETE_CAP_COLOR, 0.96);

  const parapetTop = builtHeight + TOWER_PARAPET_HEIGHT_M;
  const parapetInner = offsetPolygonCCW(roofRing, -TOWER_PARAPET_WIDTH_M);
  emitRingWalls(acc, roofRing, builtHeight, parapetTop, CONCRETE_SLAB_COLOR, false, false, seed01, builtHeight, 0.95, 1.0);
  if (parapetInner && parapetInner.length === roofRing.length) {
    emitRingWalls(acc, parapetInner, builtHeight, parapetTop, CONCRETE_SLAB_COLOR, true, false, seed01, builtHeight, 0.9, 0.95);
    emitEdgeStripQuadRing(acc, parapetInner, roofRing, parapetTop, true, CONCRETE_SLAB_COLOR, 1.0);
  }

  // Small rooftop plant box / stair & lift core placed strictly inside inset roof ring (uses -2 accent sentinel)
  const coreSource = offsetPolygonCCW(roofRing, -1.0) ?? offsetPolygonCCW(roofRing, -0.5) ?? roofRing;
  const obb = computeMinimumAreaOBB(coreSource);
  const halfU = Math.min(1.6, Math.max(0.7, obb.lengthM * 0.24));
  const halfV = Math.min(1.2, Math.max(0.6, obb.widthM * 0.24));
  if (
    pointInPolygon2D(obb.centerX, obb.centerY, roofRing) &&
    minEdgeDistanceMeters(obb.centerX, obb.centerY, roofRing) >= Math.max(halfU, halfV) * 0.85
  ) {
    emitAxisAlignedBox(
      acc,
      obb.centerX,
      -obb.centerY,
      obb.longAxis.x,
      -obb.longAxis.y,
      halfU,
      halfV,
      builtHeight,
      builtHeight + TOWER_PLANT_HEIGHT_M,
      CONCRETE_CAP_COLOR,
      0.94,
      -2.0,
    );
  }

  const solidGeometry = finalizeTowerAcc(acc);
  const podiumFrameGeometry = buildFloorFrameGeometry(outerRing);
  const upperFrameGeometry = towerRing === outerRing ? podiumFrameGeometry : buildFloorFrameGeometry(towerRing);
  const bbox = solidGeometry.boundingBox;

  return {
    buildingId,
    blockId,
    geometryId,
    configuredHeightM: rawHeight,
    floors,
    podiumFloors,
    builtHeight,
    totalTopY: builtHeight + TOWER_PLANT_HEIGHT_M,
    heightDeltaM,
    usedSetback,
    skippedSetback,
    accentHex,
    outerRing,
    obb: footprintObb,
    solidGeometry,
    podiumFrameGeometry,
    upperFrameGeometry,
    boundsMeters: {
      minX: bbox?.min.x ?? 0,
      maxX: bbox?.max.x ?? 0,
      minZ: bbox?.min.z ?? 0,
      maxZ: bbox?.max.z ?? 0,
      maxY: Math.max(parapetTop, builtHeight + TOWER_PLANT_HEIGHT_M),
    },
  };
}
