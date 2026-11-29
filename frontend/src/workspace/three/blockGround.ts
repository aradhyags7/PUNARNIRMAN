import { BufferAttribute, BufferGeometry, Color, Vector2, Vector4, type MeshStandardMaterial } from 'three';
import {
  cleanProjectedRing, extractPolygons, signedArea, triangulateRings2D,
  type OBB, type Point2D,
} from './buildingGeometry';
import {
  PHASE_TINT_ACTIVE_HEX, PHASE_TINT_ACTIVE_MIX,
  PHASE_TINT_COMPLETE_HEX, PHASE_TINT_COMPLETE_MIX,
} from './config';

export interface BlockFeature {
  geometry: unknown;
  properties: Record<string, unknown> | null;
}

export interface BuiltBlockPolygon {
  blockId: string;
  outerRing: Point2D[];
  holes: Point2D[][];
  centerX: number;
  centerZ: number;
  areaM2: number;
  clearedGeometry: BufferGeometry;
  uncoveredGeometry: BufferGeometry;
}

export interface ClearedGroundUniforms {
  uDetail: { value: number };
  uPhaseState: { value: number }; // -1.0 = active (orange), 0.0 = neutral, +1.0 = complete (teal)
  uActiveColor: { value: Color };
  uCompleteColor: { value: Color };
  uTowerCount: { value: number };
  uTowerAxes: { value: Vector4[] }; // (cx, cz, ux, uz)
  uTowerHalf: { value: Vector2[] }; // (halfLen, halfWid)
}

export function computePhaseTintWeights(phaseState: number): {
  activeWeight: number;
  completeWeight: number;
} {
  const clamped = Number.isFinite(phaseState) ? Math.max(-1, Math.min(1, phaseState)) : 0;
  return {
    activeWeight: clamped < 0 ? (-clamped) * PHASE_TINT_ACTIVE_MIX : 0,
    completeWeight: clamped > 0 ? clamped * PHASE_TINT_COMPLETE_MIX : 0,
  };
}

export interface UncoveredGroundUniforms {
  uDetail: { value: number };
}

export const CLEARED_GROUND_Y_M = -0.004;
export const UNCOVERED_GROUND_Y_M = -0.018;
const MAX_SHADER_TOWERS = 4;

function buildHorizontalBlockGeometry(
  outerRing: readonly Point2D[],
  holes: readonly Point2D[][],
  y: number,
): BufferGeometry {
  const tris = triangulateRings2D(outerRing, holes);
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  for (const tri of tris) {
    const ux = tri.b.x - tri.a.x;
    const uy = tri.b.y - tri.a.y;
    const vx = tri.c.x - tri.a.x;
    const vy = tri.c.y - tri.a.y;
    const ccw = ux * vy - uy * vx > 0;
    const p1 = ccw ? tri.b : tri.c;
    const p2 = ccw ? tri.c : tri.b;

    const base = positions.length / 3;
    positions.push(tri.a.x, y, -tri.a.y, p1.x, y, -p1.y, p2.x, y, -p2.y);
    normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
    indices.push(base, base + 1, base + 2);
  }

  const geom = new BufferGeometry();
  const vertexCount = positions.length / 3;
  geom.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geom.setAttribute('normal', new BufferAttribute(new Float32Array(normals), 3));
  const indexArray = vertexCount > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);
  geom.setIndex(new BufferAttribute(indexArray, 1));
  geom.computeBoundingBox();
  geom.computeBoundingSphere();
  return geom;
}

export function buildBlockGroundMeshes(
  blocks: readonly BlockFeature[],
  centroid: [number, number],
): BuiltBlockPolygon[] {
  const result: BuiltBlockPolygon[] = [];

  for (const feat of blocks) {
    const blockId = String(feat.properties?.block_id ?? '');
    if (!blockId) continue;
    const polygons = extractPolygons(feat.geometry);
    if (!polygons.length) continue;

    // Pick largest polygon ring if MultiPolygon
    let bestOuter: Point2D[] = [];
    let bestHoles: Point2D[][] = [];
    let bestArea = 0;

    for (const poly of polygons) {
      const rawOuter = cleanProjectedRing(poly[0], centroid);
      if (rawOuter.length < 3) continue;
      const a = signedArea(rawOuter);
      const absA = Math.abs(a);
      if (absA <= bestArea) continue;
      const outer = a < 0 ? [...rawOuter].reverse() : rawOuter;
      const holes: Point2D[][] = [];
      for (let h = 1; h < poly.length; h += 1) {
        const hole = cleanProjectedRing(poly[h], centroid);
        if (hole.length >= 3) {
          holes.push(signedArea(hole) > 0 ? [...hole].reverse() : hole);
        }
      }
      bestArea = absA;
      bestOuter = outer;
      bestHoles = holes;
    }

    if (bestOuter.length < 3 || bestArea < 1.0) continue;

    const clearedGeometry = buildHorizontalBlockGeometry(bestOuter, bestHoles, CLEARED_GROUND_Y_M);
    const uncoveredGeometry = buildHorizontalBlockGeometry(bestOuter, bestHoles, UNCOVERED_GROUND_Y_M);
    const bbox = clearedGeometry.boundingBox;
    const centerX = bbox ? (bbox.min.x + bbox.max.x) * 0.5 : 0;
    const centerZ = bbox ? (bbox.min.z + bbox.max.z) * 0.5 : 0;

    result.push({
      blockId,
      outerRing: bestOuter,
      holes: bestHoles,
      centerX,
      centerZ,
      areaM2: bestArea,
      clearedGeometry,
      uncoveredGeometry,
    });
  }

  return result;
}

const NOISE_GLSL = `
float bgHash2(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}
float bgNoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(bgHash2(i), bgHash2(i + vec2(1.0, 0.0)), u.x),
    mix(bgHash2(i + vec2(0.0, 1.0)), bgHash2(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}`;

export function updateClearedGroundTowers(
  uniforms: ClearedGroundUniforms,
  obbs: readonly OBB[],
): void {
  const count = Math.min(MAX_SHADER_TOWERS, obbs.length);
  uniforms.uTowerCount.value = count;
  for (let i = 0; i < MAX_SHADER_TOWERS; i += 1) {
    if (i < count) {
      const obb = obbs[i];
      uniforms.uTowerAxes.value[i].set(obb.centerX, -obb.centerY, obb.longAxis.x, -obb.longAxis.y);
      uniforms.uTowerHalf.value[i].set(obb.lengthM * 0.5, obb.widthM * 0.5);
    } else {
      uniforms.uTowerAxes.value[i].set(0, 0, 1, 0);
      uniforms.uTowerHalf.value[i].set(0, 0);
    }
  }
}

export function applyClearedGroundShader(
  material: MeshStandardMaterial,
  initial: { detail: boolean; phaseState: number; towerObbs: readonly OBB[] },
): ClearedGroundUniforms {
  const axes = Array.from({ length: MAX_SHADER_TOWERS }, () => new Vector4(0, 0, 1, 0));
  const half = Array.from({ length: MAX_SHADER_TOWERS }, () => new Vector2(0, 0));
  const uniforms: ClearedGroundUniforms = {
    uDetail: { value: initial.detail ? 1.0 : 0.0 },
    uPhaseState: { value: initial.phaseState },
    uActiveColor: { value: new Color(PHASE_TINT_ACTIVE_HEX) },
    uCompleteColor: { value: new Color(PHASE_TINT_COMPLETE_HEX) },
    uTowerCount: { value: 0 },
    uTowerAxes: { value: axes },
    uTowerHalf: { value: half },
  };
  updateClearedGroundTowers(uniforms, initial.towerObbs);
  material.userData.clearedGroundUniforms = uniforms;
  material.customProgramCacheKey = () => 'punarnirman-cleared-ground-v2';

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uDetail = uniforms.uDetail;
    shader.uniforms.uPhaseState = uniforms.uPhaseState;
    shader.uniforms.uActiveColor = uniforms.uActiveColor;
    shader.uniforms.uCompleteColor = uniforms.uCompleteColor;
    shader.uniforms.uTowerCount = uniforms.uTowerCount;
    shader.uniforms.uTowerAxes = uniforms.uTowerAxes;
    shader.uniforms.uTowerHalf = uniforms.uTowerHalf;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec2 vGroundXZ;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vGroundXZ = position.xz;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uDetail;
uniform float uPhaseState;
uniform vec3 uActiveColor;
uniform vec3 uCompleteColor;
uniform float uTowerCount;
uniform vec4 uTowerAxes[${MAX_SHADER_TOWERS}];
uniform vec2 uTowerHalf[${MAX_SHADER_TOWERS}];
varying vec2 vGroundXZ;
${NOISE_GLSL}

float towerBoxSdf(vec2 p, vec4 ax, vec2 halfExt) {
  vec2 d = p - ax.xy;
  vec2 uAxis = ax.zw;
  vec2 vAxis = vec2(-uAxis.y, uAxis.x);
  vec2 local = vec2(dot(d, uAxis), dot(d, vAxis));
  vec2 q = abs(local) - halfExt;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
vec3 paverCol = diffuseColor.rgb;
if (uDetail > 0.5) {
  float distM = length(vViewPosition);
  float distFade = 1.0 - smoothstep(180.0, 440.0, distM);
  vec2 fw = max(fwidth(vGroundXZ), vec2(0.001));
  float aaFade = 1.0 - smoothstep(0.28, 0.65, max(fw.x, fw.y));
  float mask = clamp(distFade * aaFade, 0.0, 1.0);

  // Large concrete paver grid (~1.2 m) + soft mineral noise
  vec2 tileIdx = floor(vGroundXZ / 1.2);
  vec2 tileLocal = fract(vGroundXZ / 1.2) * 1.2;
  float edgeDist = min(min(tileLocal.x, 1.2 - tileLocal.x), min(tileLocal.y, 1.2 - tileLocal.y));
  float jointFw = clamp(max(fw.x, fw.y) * 0.7, 0.015, 0.09);
  float jointLine = 1.0 - smoothstep(0.025 - jointFw, 0.048 + jointFw, edgeDist);
  float tileTone = 0.96 + 0.07 * bgHash2(tileIdx);
  float macroNoise = 0.96 + 0.08 * bgNoise2(vGroundXZ * 0.085);

  paverCol = paverCol * tileTone * macroNoise;
  paverCol *= mix(1.0, 0.88, jointLine * 0.75 * mask);

  // Soft darker apron around each tower footprint (~0..3.4 m skirt)
  float minTowerDist = 99.0;
  for (int i = 0; i < ${MAX_SHADER_TOWERS}; i += 1) {
    if (float(i) < uTowerCount) {
      minTowerDist = min(minTowerDist, towerBoxSdf(vGroundXZ, uTowerAxes[i], uTowerHalf[i]));
    }
  }
  if (minTowerDist < 3.6) {
    float apron = 1.0 - smoothstep(0.15, 3.4, max(0.0, minTowerDist));
    paverCol *= mix(1.0, 0.78, apron * 0.85);
  }
}

// Clear phase tint matching legend & Gantt (tweenable active orange <-> complete teal)
float activeW = clamp(-uPhaseState, 0.0, 1.0) * ${PHASE_TINT_ACTIVE_MIX.toFixed(2)};
float completeW = clamp(uPhaseState, 0.0, 1.0) * ${PHASE_TINT_COMPLETE_MIX.toFixed(2)};
paverCol = mix(paverCol, uActiveColor, activeW);
paverCol = mix(paverCol, uCompleteColor, completeW);
diffuseColor.rgb = paverCol;`,
      );
  };

  return uniforms;
}

export function applyUncoveredGroundShader(
  material: MeshStandardMaterial,
  initialDetail: boolean,
): UncoveredGroundUniforms {
  const uniforms: UncoveredGroundUniforms = {
    uDetail: { value: initialDetail ? 1.0 : 0.0 },
  };
  material.userData.uncoveredGroundUniforms = uniforms;
  material.customProgramCacheKey = () => 'punarnirman-uncovered-ground-v1';

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uDetail = uniforms.uDetail;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec2 vUncovXZ;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vUncovXZ = position.xz;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uDetail;
varying vec2 vUncovXZ;
${NOISE_GLSL}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
if (uDetail > 0.5) {
  float distM = length(vViewPosition);
  float distFade = 1.0 - smoothstep(180.0, 460.0, distM);
  float coarse = bgNoise2(vUncovXZ * 0.06);
  float grain = bgNoise2(vUncovXZ * 0.55);
  float shade = mix(1.0, 0.94 + 0.09 * coarse + 0.04 * grain, distFade);
  diffuseColor.rgb *= clamp(shade, 0.90, 1.06);
}`,
      );
  };

  return uniforms;
}
