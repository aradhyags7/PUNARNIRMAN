import { BufferAttribute, BufferGeometry, CylinderGeometry, Matrix4, Quaternion, Euler } from 'three';
import {
  buildBuildingGeometries, evaluateRoofHeightAt, minEdgeDistanceMeters, offsetPolygonCCW,
  pointInPolygon2D, signedArea, type BuildingFeature, type BuildingRoofRecord, type Point2D,
} from './buildingGeometry';
import { PROP_MAX_WATER_TANKS, PROP_MIN_INSET_M } from './config';
import { createSeededRng } from './rng';

export type PropKind = 'waterTank' | 'ventPipe' | 'antennaDish';

export interface PropPlacement {
  kind: PropKind;
  blockId: string;
  buildingId: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: number;
  radiusM: number;
  colorHex: string;
}

export interface RoofPropsPlan {
  placements: PropPlacement[];
  byBlock: Map<string, Record<PropKind, PropPlacement[]>>;
  counts: Record<PropKind, number>;
}

const MAX_PLACEMENT_ATTEMPTS = 14;

function computeRingBounds(ring: readonly Point2D[]): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of ring) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, maxX, minY, maxY };
}

function tryPlaceOnRoof(
  roof: BuildingRoofRecord,
  insetRing: readonly Point2D[],
  insetBounds: { minX: number; maxX: number; minY: number; maxY: number },
  kind: PropKind,
  propRadiusM: number,
  colorHex: string,
  existingOnRoof: readonly PropPlacement[],
  rng: () => number,
): PropPlacement | null {
  const spanX = insetBounds.maxX - insetBounds.minX;
  const spanY = insetBounds.maxY - insetBounds.minY;
  if (spanX < 0.05 || spanY < 0.05) return null;

  for (let attempt = 0; attempt < MAX_PLACEMENT_ATTEMPTS; attempt += 1) {
    const px = insetBounds.minX + rng() * spanX;
    const py = insetBounds.minY + rng() * spanY;
    if (!pointInPolygon2D(px, py, insetRing, roof.holes)) continue;
    if (minEdgeDistanceMeters(px, py, roof.outerRing) < PROP_MIN_INSET_M) continue;

    let holeTooClose = false;
    for (const hole of roof.holes) {
      if (minEdgeDistanceMeters(px, py, hole) < PROP_MIN_INSET_M) {
        holeTooClose = true;
        break;
      }
    }
    if (holeTooClose) continue;

    if (roof.roofType === 'gable') {
      const vDist = Math.abs(
        (px - roof.obb.centerX) * roof.obb.shortAxis.x + (py - roof.obb.centerY) * roof.obb.shortAxis.y,
      );
      if (vDist < 0.45) continue;
    }

    let overlaps = false;
    for (const prev of existingOnRoof) {
      const dist = Math.hypot(px - prev.x, -py - prev.z);
      if (dist < propRadiusM + prev.radiusM + 0.35) {
        overlaps = true;
        break;
      }
    }
    if (overlaps) continue;

    const roofY = evaluateRoofHeightAt(roof, px, py);
    return {
      kind,
      blockId: roof.blockId,
      buildingId: roof.buildingId,
      x: px,
      y: roofY,
      z: -py,
      yaw: rng() * Math.PI * 2,
      scale: 0.92 + rng() * 0.16,
      radiusM: propRadiusM,
      colorHex,
    };
  }

  return null;
}

export function generateRoofProps(roofs: readonly BuildingRoofRecord[]): RoofPropsPlan {
  const placements: PropPlacement[] = [];
  const byBlock = new Map<string, Record<PropKind, PropPlacement[]>>();
  const counts: Record<PropKind, number> = { waterTank: 0, ventPipe: 0, antennaDish: 0 };

  const getBlockBuckets = (blockId: string): Record<PropKind, PropPlacement[]> => {
    let bucket = byBlock.get(blockId);
    if (!bucket) {
      bucket = { waterTank: [], ventPipe: [], antennaDish: [] };
      byBlock.set(blockId, bucket);
    }
    return bucket;
  };

  for (const roof of roofs) {
    if (roof.holes.length > 0) continue;
    const insetRing = offsetPolygonCCW(roof.outerRing, -(PROP_MIN_INSET_M + 0.04));
    if (!insetRing || signedArea(insetRing) < 1.2) continue;

    const insetBounds = computeRingBounds(insetRing);
    const rng = createSeededRng(`${roof.buildingId}:props`);
    const roofLocal: PropPlacement[] = [];

    if (roof.roofType === 'flatParapet' && counts.waterTank < PROP_MAX_WATER_TANKS && rng() < 0.64) {
      const tankRoll = rng();
      const tankColor = tankRoll < 0.45
        ? '#e8e6e0'
        : tankRoll < 0.72
          ? '#8db6d2'
          : tankRoll < 0.90
            ? '#96a69c'
            : '#2b5478';
      const tank = tryPlaceOnRoof(roof, insetRing, insetBounds, 'waterTank', 0.48, tankColor, roofLocal, rng);
      if (tank) {
        roofLocal.push(tank);
        placements.push(tank);
        getBlockBuckets(roof.blockId).waterTank.push(tank);
        counts.waterTank += 1;
      }
    } else if (roof.roofType !== 'flatParapet' && rng() < 0.16) {
      const ventColor = rng() < 0.65 ? '#70767b' : '#855c4c';
      const vent = tryPlaceOnRoof(roof, insetRing, insetBounds, 'ventPipe', 0.12, ventColor, roofLocal, rng);
      if (vent) {
        roofLocal.push(vent);
        placements.push(vent);
        getBlockBuckets(roof.blockId).ventPipe.push(vent);
        counts.ventPipe += 1;
      }
    }

    if (rng() < 0.11) {
      const dishColor = rng() < 0.55 ? '#9ca2a8' : '#8b9198';
      const dish = tryPlaceOnRoof(roof, insetRing, insetBounds, 'antennaDish', 0.34, dishColor, roofLocal, rng);
      if (dish) {
        // Aim dish roughly toward south/southwest sky cleanly while preserving deterministic variation
        dish.yaw = -0.35 + (rng() - 0.5) * 0.9;
        roofLocal.push(dish);
        placements.push(dish);
        getBlockBuckets(roof.blockId).antennaDish.push(dish);
        counts.antennaDish += 1;
      }
    }
  }

  return { placements, byBlock, counts };
}

export function generateRoofPropsFromFeatures(
  features: readonly BuildingFeature[],
  centroidOverride?: [number, number],
): RoofPropsPlan {
  const built = buildBuildingGeometries(features, centroidOverride);
  const plan = generateRoofProps(built.roofs);
  for (const geom of built.blocks.values()) {
    geom.dispose();
  }
  return plan;
}

function mergeSimpleGeometries(parts: readonly BufferGeometry[]): BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  for (const part of parts) {
    const pos = part.getAttribute('position');
    const norm = part.getAttribute('normal');
    const idx = part.getIndex();
    const base = positions.length / 3;

    for (let i = 0; i < pos.count; i += 1) {
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      normals.push(norm.getX(i), norm.getY(i), norm.getZ(i));
    }
    if (idx) {
      for (let i = 0; i < idx.count; i += 1) {
        indices.push(base + idx.getX(i));
      }
    } else {
      for (let i = 0; i < pos.count; i += 1) {
        indices.push(base + i);
      }
    }
  }

  const merged = new BufferGeometry();
  merged.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  merged.setAttribute('normal', new BufferAttribute(new Float32Array(normals), 3));
  merged.setIndex(new BufferAttribute(new Uint16Array(indices), 1));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

export function createPropGeometries(): Record<PropKind, BufferGeometry> {
  const tankBody = new CylinderGeometry(0.44, 0.45, 0.96, 10);
  tankBody.translate(0, 0.46, 0);
  const tankLid = new CylinderGeometry(0.47, 0.47, 0.10, 10);
  tankLid.translate(0, 0.97, 0);
  const waterTank = mergeSimpleGeometries([tankBody, tankLid]);
  tankBody.dispose();
  tankLid.dispose();

  const vent = new CylinderGeometry(0.08, 0.09, 0.78, 6);
  vent.translate(0, 0.25, 0); // sinks -0.14 m into sloped roof
  const ventPipe = mergeSimpleGeometries([vent]);
  vent.dispose();

  const mast = new CylinderGeometry(0.035, 0.045, 0.85, 6);
  mast.translate(0, 0.28, 0); // sinks -0.145 m into sloped roof
  const dish = new CylinderGeometry(0.32, 0.06, 0.14, 8);
  const tilt = new Matrix4().makeRotationFromQuaternion(new Quaternion().setFromEuler(new Euler(0.65, 0, 0)));
  dish.applyMatrix4(tilt);
  dish.translate(0, 0.72, 0.05);
  const antennaDish = mergeSimpleGeometries([mast, dish]);
  mast.dispose();
  dish.dispose();

  return { waterTank, ventPipe, antennaDish };
}
