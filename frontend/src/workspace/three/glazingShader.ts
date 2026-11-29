import { Color, type MeshDepthMaterial, type MeshStandardMaterial } from 'three';
import { TOWER_FLOOR_HEIGHT_M } from './config';

export interface GlazingShaderUniforms {
  uRevealHeight: { value: number };
  uGlazingDetail: { value: number };
  uCompletedTint: { value: number };
  uEmissiveGlow: { value: number };
  uAccentColor: { value: Color };
}

const GLAZING_FADE_START_M = 260;
const GLAZING_FADE_END_M = 680;

export function applyGlazingShader(
  material: MeshStandardMaterial,
  depthMaterial: MeshDepthMaterial,
  initial: {
    revealHeight: number;
    glazingDetail: boolean;
    completed: boolean;
    emissiveGlow: boolean;
    accentHex?: string;
  },
): GlazingShaderUniforms {
  const uniforms: GlazingShaderUniforms = {
    uRevealHeight: { value: initial.revealHeight },
    uGlazingDetail: { value: initial.glazingDetail ? 1.0 : 0.0 },
    uCompletedTint: { value: initial.completed ? 1.0 : 0.0 },
    uEmissiveGlow: { value: initial.emissiveGlow ? 1.0 : 0.0 },
    uAccentColor: { value: new Color(initial.accentHex ?? '#3b7d72') },
  };
  material.userData.glazingUniforms = uniforms;
  material.customProgramCacheKey = () => 'punarnirman-glazing-v2';

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uRevealHeight = uniforms.uRevealHeight;
    shader.uniforms.uGlazingDetail = uniforms.uGlazingDetail;
    shader.uniforms.uCompletedTint = uniforms.uCompletedTint;
    shader.uniforms.uEmissiveGlow = uniforms.uEmissiveGlow;
    shader.uniforms.uAccentColor = uniforms.uAccentColor;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec3 aFacadeMeta;
varying vec2 vGlazeUv;
varying vec3 vGlazeMeta;
varying float vTowerLocalY;`,
      )
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
vGlazeUv = uv;
vGlazeMeta = aFacadeMeta;
vTowerLocalY = position.y;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uRevealHeight;
uniform float uGlazingDetail;
uniform float uCompletedTint;
uniform float uEmissiveGlow;
uniform vec3 uAccentColor;
varying vec2 vGlazeUv;
varying vec3 vGlazeMeta;
varying float vTowerLocalY;`,
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
if (vTowerLocalY > uRevealHeight) discard;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float towerGlassMask = 0.0;
if (uGlazingDetail > 0.5) {
  // Subtle teal concrete accent for completed rehabilitation towers
  vec3 tealConcrete = diffuseColor.rgb * vec3(0.68, 0.94, 0.88) + vec3(0.0, 0.042, 0.038);
  if (uCompletedTint > 0.5) {
    diffuseColor.rgb = mix(diffuseColor.rgb, tealConcrete, 0.24);
  }

  // Per-tower architectural accent tag (rooftop plant box & podium entrance canopy)
  if (vGlazeUv.y < -1.5) {
    diffuseColor.rgb = mix(diffuseColor.rgb, uAccentColor, 0.82);
  }

  if (vGlazeUv.y >= 0.0 && vGlazeMeta.y > 0.4) {
    float distM = length(vViewPosition);
    float distFade = 1.0 - smoothstep(${GLAZING_FADE_START_M.toFixed(1)}, ${GLAZING_FADE_END_M.toFixed(1)}, distM);
    vec2 uvFw = max(fwidth(vGlazeUv), vec2(0.001));
    float maxFw = max(uvFw.x, uvFw.y);
    float aaFade = 1.0 - smoothstep(0.55, 1.15, maxFw);
    float edgeFw = clamp(maxFw * 0.7, 0.015, 0.09);
    float detailMask = clamp(distFade * aaFade, 0.0, 1.0);

    if (detailMask > 0.01) {
      float wallU = vGlazeUv.x;
      float wallV = vGlazeUv.y;
      float edgeLen = vGlazeMeta.y;
      float floorH = ${TOWER_FLOOR_HEIGHT_M.toFixed(2)};
      float localV = mod(wallV, floorH);

      // Ribbon band: ~65% of floor height (0.68 m .. 2.76 m in 3.2 m floor)
      float bandBottom = 0.68;
      float bandTop = 2.76;
      float inBandV = smoothstep(bandBottom - edgeFw, bandBottom + edgeFw, localV)
        * (1.0 - smoothstep(bandTop - edgeFw, bandTop + edgeFw, localV));

      // Corner margins & evenly spaced ~3.0 m mullions
      float inCornerU = smoothstep(0.22 - edgeFw, 0.22 + edgeFw, wallU)
        * (1.0 - smoothstep(edgeLen - 0.22 - edgeFw, edgeLen - 0.22 + edgeFw, wallU));
      float bays = max(1.0, floor(edgeLen / 3.0 + 0.5));
      float bayW = edgeLen / bays;
      float bayLocalU = mod(wallU, bayW);
      float distFromMullion = min(bayLocalU, bayW - bayLocalU);
      float notMullion = smoothstep(0.055 - edgeFw * 0.5, 0.055 + edgeFw * 0.5, distFromMullion);

      float glassMask = clamp(inBandV * inCornerU * notMullion, 0.0, 1.0) * detailMask;

      // Darker architectural podium ground-floor band & crisper bluer sky-tinted glazing
      float isGroundBand = 1.0 - smoothstep(3.12, 3.22, wallV);
      vec3 darkBase = vec3(0.145, 0.160, 0.178);
      vec3 skyReflect = vec3(0.39, 0.62, 0.79);
      vec3 deepGlass = uCompletedTint > 0.5 ? vec3(0.055, 0.145, 0.215) : vec3(0.068, 0.135, 0.215);
      vec3 viewDirV = normalize(vViewPosition);
      float fresnel = pow(clamp(1.0 - abs(dot(normalize(vNormal), viewDirV)), 0.0, 1.0), 2.1);
      float verticalSky = clamp((localV - bandBottom) / (bandTop - bandBottom), 0.0, 1.0);
      vec3 glassColor = mix(deepGlass, skyReflect, clamp(fresnel * 0.70 + verticalSky * 0.30, 0.0, 0.88));

      diffuseColor.rgb = mix(diffuseColor.rgb, darkBase, isGroundBand * detailMask * 0.72);
      diffuseColor.rgb = mix(diffuseColor.rgb, glassColor, glassMask);
      towerGlassMask = glassMask;
    }
  }
}`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.18, towerGlassMask * 0.9);`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
if (uEmissiveGlow > 0.5 && towerGlassMask > 0.05) {
  totalEmissiveRadiance += vec3(0.28, 0.22, 0.13) * towerGlassMask;
}`,
      );
  };

  depthMaterial.customProgramCacheKey = () => 'punarnirman-glazing-depth-v1';
  depthMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.uRevealHeight = uniforms.uRevealHeight;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying float vDepthLocalY;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vDepthLocalY = position.y;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uRevealHeight;
varying float vDepthLocalY;`,
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
if (vDepthLocalY > uRevealHeight) discard;`,
      );
  };

  return uniforms;
}
