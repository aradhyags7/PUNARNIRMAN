import type { MeshStandardMaterial } from 'three';
import {
  FACADE_DETAIL_FADE_END_M,
  FACADE_DETAIL_FADE_START_M,
  FACADE_WINDOW_CELL_W_M,
} from './config';

export interface FacadeShaderUniforms {
  uFacadeDetail: { value: number };
}

export function applyFacadeShader(material: MeshStandardMaterial, initialDetail: boolean): FacadeShaderUniforms {
  const uniforms: FacadeShaderUniforms = {
    uFacadeDetail: { value: initialDetail ? 1.0 : 0.0 },
  };
  material.userData.facadeUniforms = uniforms;
  material.customProgramCacheKey = () => 'punarnirman-facade-v1';

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uFacadeDetail = uniforms.uFacadeDetail;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec3 aFacadeMeta;
varying vec2 vFacadeUv;
varying vec3 vFacadeMeta;`,
      )
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
vFacadeUv = uv;
vFacadeMeta = aFacadeMeta;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uFacadeDetail;
varying vec2 vFacadeUv;
varying vec3 vFacadeMeta;

float facadeHash1(float n) {
  return fract(sin(n * 127.1 + 311.7) * 43758.5453123);
}

float facadeHash2(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float facadeNoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = facadeHash2(i);
  float b = facadeHash2(i + vec2(1.0, 0.0));
  float c = facadeHash2(i + vec2(0.0, 1.0));
  float d = facadeHash2(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float facadeWindowMask = 0.0;
if (uFacadeDetail > 0.5 && vFacadeUv.y >= 0.0 && vFacadeMeta.y > 0.4) {
  float distM = length(vViewPosition);
  float distFade = 1.0 - smoothstep(${FACADE_DETAIL_FADE_START_M.toFixed(1)}, ${FACADE_DETAIL_FADE_END_M.toFixed(1)}, distM);
  vec2 uvFootprint = max(fwidth(vFacadeUv), vec2(0.001));
  float maxFw = max(uvFootprint.x, uvFootprint.y);
  float aaFade = 1.0 - smoothstep(0.45, 0.90, maxFw);
  float edgeFw = clamp(maxFw * 0.75, 0.015, 0.09);
  float detailMask = clamp(distFade * aaFade, 0.0, 1.0);

  if (detailMask > 0.01) {
    float wallU = vFacadeUv.x;
    float wallV = vFacadeUv.y;
    float seed = vFacadeMeta.x;
    float edgeLen = vFacadeMeta.y;
    float eaveH = vFacadeMeta.z;

    // Subtle weathering stains & vertical grime streaks near eaves and ground
    float blotch = facadeNoise2(vec2(wallU * 0.42, wallV * 0.52) + vec2(seed * 41.0, seed * 17.0));
    float streak = facadeNoise2(vec2(wallU * 2.1 + seed * 23.0, wallV * 0.22));
    float eaveGrime = smoothstep(max(0.0, eaveH - 0.85), eaveH, wallV);
    float baseGrime = 1.0 - smoothstep(0.0, 0.95, wallV);
    float weatherFactor = mix(1.0, 0.87 + 0.16 * blotch - 0.07 * streak * (eaveGrime + baseGrime * 0.7), detailMask);
    diffuseColor.rgb *= clamp(weatherFactor, 0.78, 1.04);

    // Architectural grid: 2.6 m ground storey + 2.8 m upper storeys
    float cellW = ${FACADE_WINDOW_CELL_W_M.toFixed(2)};
    float wallSeed = floor(seed * 257.0);
    float edgeTag = floor(edgeLen * 7.3);
    float numCols = floor(edgeLen / cellW);
    float totalGridW = numCols * cellW;
    float marginU = (edgeLen - totalGridW) * 0.5;
    float gridU = wallU - marginU;

    float row = wallV < 2.6 ? 0.0 : floor((wallV - 2.6) / 2.8) + 1.0;
    float rowLocalV = row < 0.5 ? wallV : (wallV - 2.6 - (row - 1.0) * 2.8);
    float rowHeight = row < 0.5 ? 2.6 : 2.8;

    float opennessRoll = facadeHash1(seed * 93.7 + 0.13);
    float bldgDensity = opennessRoll < 0.24 ? 0.18 : (opennessRoll < 0.72 ? 0.36 : 0.56);
    float wallTurn = facadeHash2(vec2(wallSeed, edgeTag));
    if (wallTurn < 0.22) bldgDensity *= 0.35;

    if (numCols >= 1.0 && gridU > 0.0 && gridU < totalGridW && wallU > 0.22 && wallU < edgeLen - 0.22 && wallV < eaveH - 0.20) {
      float col = floor(gridU / cellW);
      float cellU = gridU - col * cellW;
      float dxCenter = abs(cellU - cellW * 0.5);

      // Rare ground-level door (~0.9 m x 2.0 m)
      float doorRoll = facadeHash2(vec2(wallSeed + 19.0, edgeTag + 7.0));
      float doorCol = floor(facadeHash2(vec2(edgeTag + 3.0, wallSeed)) * numCols);
      bool hasDoor = edgeLen >= 2.2 && doorRoll < 0.34 && row < 0.5 && col == doorCol;

      if (hasDoor) {
        float doorFill = (1.0 - smoothstep(0.45 - edgeFw, 0.45 + edgeFw, dxCenter))
          * (1.0 - smoothstep(2.00 - edgeFw, 2.00 + edgeFw, wallV));
        float frameFill = (1.0 - smoothstep(0.52 - edgeFw, 0.52 + edgeFw, dxCenter))
          * (1.0 - smoothstep(2.08 - edgeFw, 2.08 + edgeFw, wallV)) * (1.0 - doorFill);
        vec3 doorColor = diffuseColor.rgb * 0.18 + vec3(0.020, 0.014, 0.009);
        vec3 frameColor = diffuseColor.rgb * 1.15 + vec3(0.022);
        diffuseColor.rgb = mix(diffuseColor.rgb, frameColor, frameFill * detailMask * 0.85);
        diffuseColor.rgb = mix(diffuseColor.rgb, doorColor, doorFill * detailMask);
      } else {
        float winCellHash = facadeHash2(vec2(col + wallSeed * 13.0, row * 31.0 + edgeTag));
        if (winCellHash < bldgDensity && rowHeight - rowLocalV > 0.32) {
          float dyCenter = abs(rowLocalV - 1.38);
          float glassFill = (1.0 - smoothstep(0.36 - edgeFw, 0.36 + edgeFw, dxCenter))
            * (1.0 - smoothstep(0.46 - edgeFw, 0.46 + edgeFw, dyCenter));
          float frameFill = (1.0 - smoothstep(0.44 - edgeFw, 0.44 + edgeFw, dxCenter))
            * (1.0 - smoothstep(0.54 - edgeFw, 0.54 + edgeFw, dyCenter)) * (1.0 - glassFill);
          vec3 glassColor = diffuseColor.rgb * 0.15 + vec3(0.012, 0.020, 0.032);
          vec3 frameColor = diffuseColor.rgb * 1.16 + vec3(0.024);
          diffuseColor.rgb = mix(diffuseColor.rgb, frameColor, frameFill * detailMask * 0.85);
          diffuseColor.rgb = mix(diffuseColor.rgb, glassColor, glassFill * detailMask);
          facadeWindowMask = glassFill * detailMask;
        }
      }
    }
  }
}`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.24, facadeWindowMask * 0.85);`,
      );
  };

  return uniforms;
}
