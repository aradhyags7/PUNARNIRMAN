import {
  BufferAttribute, BufferGeometry, Color, CylinderGeometry, DodecahedronGeometry, IcosahedronGeometry,
} from 'three';
import {
  minEdgeDistanceMeters, offsetPolygonCCW, pointInPolygon2D, signedArea, type Point2D,
} from './buildingGeometry';
import {
  LANDSCAPING_EDGE_MARGIN_M, LANDSCAPING_MAX_SHRUBS, LANDSCAPING_MAX_TREES,
  LANDSCAPING_TOWER_MARGIN_M,
} from './config';
import { createSeededRng } from './rng';

export type LandscapeKind = 'tree' | 'shrub';

export interface LandscapePlacement {
  kind: LandscapeKind;
  blockId: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: number;
  colorHex: string;
}

export interface LandscapeBlockTarget {
  blockId: string;
  outerRing: readonly Point2D[];
  holes: readonly Point2D[][];
  towerOuterRings: readonly Point2D[][];
}

export interface LandscapingPlan {
  placements: LandscapePlacement[];
  byBlock: Map<string, Record<LandscapeKind, LandscapePlacement[]>>;
  counts: Record<LandscapeKind, number>;
}

const TREE_CANOPY_PALETTE = ['#648d59', '#739b62', '#5b8153', '#7ea36b'] as const;
const SHRUB_PALETTE = ['#6f9660', '#5e8554', '#7ca068', '#688c5b'] as const;
const MAX_PER_BLOCK_TREES = 22;
const MAX_PER_BLOCK_SHRUBS = 26;
const TREE_SPACING_M = 4.6;
const SHRUB_SPACING_M = 2.2;

function mergeColoredParts(parts: ReadonlyArray<{ geom: BufferGeometry; tint: Color }>): BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  for (const { geom, tint } of parts) {
    const pos = geom.getAttribute('position');
    const norm = geom.getAttribute('normal');
    const idx = geom.getIndex();
    const base = positions.length / 3;

    for (let i = 0; i < pos.count; i += 1) {
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      normals.push(norm.getX(i), norm.getY(i), norm.getZ(i));
      colors.push(tint.r, tint.g, tint.b);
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
  merged.setAttribute('color', new BufferAttribute(new Float32Array(colors), 3));
  merged.setIndex(new BufferAttribute(new Uint16Array(indices), 1));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

export function createLandscapeGeometries(): Record<LandscapeKind, BufferGeometry> {
  const trunk = new CylinderGeometry(0.14, 0.21, 1.8, 6);
  trunk.translate(0, 0.9, 0);

  const lowerCrown = new IcosahedronGeometry(1.55, 0);
  lowerCrown.scale(1.0, 0.92, 1.0);
  lowerCrown.translate(0, 2.75, 0);

  const upperCrown = new DodecahedronGeometry(1.1, 0);
  upperCrown.scale(0.95, 0.95, 0.95);
  upperCrown.translate(0.15, 3.85, -0.1);

  const tree = mergeColoredParts([
    { geom: trunk, tint: new Color('#6e533e') },
    { geom: lowerCrown, tint: new Color('#eff2ec') },
    { geom: upperCrown, tint: new Color('#ffffff') },
  ]);
  trunk.dispose();
  lowerCrown.dispose();
  upperCrown.dispose();

  const mainBush = new IcosahedronGeometry(0.68, 0);
  mainBush.scale(1.15, 0.72, 1.05);
  mainBush.translate(0, 0.36, 0);

  const sideBush = new DodecahedronGeometry(0.45, 0);
  sideBush.scale(1.05, 0.75, 0.95);
  sideBush.translate(0.36, 0.26, 0.14);

  const shrub = mergeColoredParts([
    { geom: mainBush, tint: new Color('#f2f5ee') },
    { geom: sideBush, tint: new Color('#e4ebdf') },
  ]);
  mainBush.dispose();
  sideBush.dispose();

  return { tree, shrub };
}

function isPointClearForLandscape(
  px: number,
  py: number,
  block: LandscapeBlockTarget,
  existing: readonly LandscapePlacement[],
  minBlockEdgeM: number,
  minOtherDistM: number,
): boolean {
  if (!pointInPolygon2D(px, py, block.outerRing, block.holes)) return false;
  if (minEdgeDistanceMeters(px, py, block.outerRing) < minBlockEdgeM) return false;

  for (const hole of block.holes) {
    if (minEdgeDistanceMeters(px, py, hole) < minBlockEdgeM) return false;
  }

  for (const towerRing of block.towerOuterRings) {
    if (pointInPolygon2D(px, py, towerRing)) return false;
    if (minEdgeDistanceMeters(px, py, towerRing) < LANDSCAPING_TOWER_MARGIN_M) return false;
  }

  for (const other of existing) {
    const minSep = minOtherDistM;
    if (Math.hypot(px - other.x, -py - other.z) < minSep) return false;
  }
  return true;
}

export function generateBlockLandscaping(
  blocks: readonly LandscapeBlockTarget[],
): LandscapingPlan {
  const placements: LandscapePlacement[] = [];
  const byBlock = new Map<string, Record<LandscapeKind, LandscapePlacement[]>>();
  const counts: Record<LandscapeKind, number> = { tree: 0, shrub: 0 };

  const sortedBlocks = [...blocks].sort((a, b) => a.blockId.localeCompare(b.blockId));

  for (const block of sortedBlocks) {
    if (block.outerRing.length < 3 || block.towerOuterRings.length === 0) continue;
    const inset = offsetPolygonCCW(block.outerRing, -LANDSCAPING_EDGE_MARGIN_M);
    const sampleRing = inset && Math.abs(signedArea(inset)) > 4 ? inset : block.outerRing;

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of sampleRing) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const spanX = maxX - minX;
    const spanY = maxY - minY;
    if (spanX < 4 || spanY < 4) continue;

    const rng = createSeededRng(`${block.blockId}:landscape`);
    const localPlacements: LandscapePlacement[] = [];
    const blockTrees: LandscapePlacement[] = [];
    const blockShrubs: LandscapePlacement[] = [];
    byBlock.set(block.blockId, { tree: blockTrees, shrub: blockShrubs });

    const treeAttempts = 120;
    for (let i = 0; i < treeAttempts; i += 1) {
      if (counts.tree >= LANDSCAPING_MAX_TREES || blockTrees.length >= MAX_PER_BLOCK_TREES) break;
      const px = minX + rng() * spanX;
      const py = minY + rng() * spanY;
      if (!isPointClearForLandscape(px, py, block, localPlacements, LANDSCAPING_EDGE_MARGIN_M, TREE_SPACING_M)) {
        continue;
      }
      const item: LandscapePlacement = {
        kind: 'tree',
        blockId: block.blockId,
        x: px,
        y: -0.004,
        z: -py,
        yaw: rng() * Math.PI * 2,
        scale: 0.78 + rng() * 0.44,
        colorHex: TREE_CANOPY_PALETTE[Math.floor(rng() * TREE_CANOPY_PALETTE.length)],
      };
      localPlacements.push(item);
      blockTrees.push(item);
      placements.push(item);
      counts.tree += 1;
    }

    const shrubAttempts = 140;
    for (let i = 0; i < shrubAttempts; i += 1) {
      if (counts.shrub >= LANDSCAPING_MAX_SHRUBS || blockShrubs.length >= MAX_PER_BLOCK_SHRUBS) break;
      const px = minX + rng() * spanX;
      const py = minY + rng() * spanY;
      if (!isPointClearForLandscape(px, py, block, localPlacements, LANDSCAPING_EDGE_MARGIN_M, SHRUB_SPACING_M)) {
        continue;
      }
      const item: LandscapePlacement = {
        kind: 'shrub',
        blockId: block.blockId,
        x: px,
        y: -0.004,
        z: -py,
        yaw: rng() * Math.PI * 2,
        scale: 0.8 + rng() * 0.45,
        colorHex: SHRUB_PALETTE[Math.floor(rng() * SHRUB_PALETTE.length)],
      };
      localPlacements.push(item);
      blockShrubs.push(item);
      placements.push(item);
      counts.shrub += 1;
    }
  }

  return { placements, byBlock, counts };
}
