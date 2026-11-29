import {
  DIRECTIONAL_INTENSITY, HEMISPHERE_INTENSITY, SUN_AZIMUTH_DEG, SUN_ELEVATION_DEG,
} from './config';

export interface SolarSample {
  timeHours: number;
  azimuthDeg: number;
  elevationDeg: number;
  directionalIntensity: number;
  hemisphereIntensity: number;
  sunColorHex: string;
  skyColorHex: string;
  fogColorHex: string;
  satelliteFogColorHex: string;
}

const DEG_TO_RAD = Math.PI / 180;
// Dharavi, Mumbai latitude (~19.04 N) and fixed November representative declination (-11.8 deg)
const MUMBAI_LAT_RAD = 19.04 * DEG_TO_RAD;
const FIXED_DECL_RAD = -11.8 * DEG_TO_RAD;

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpHex(hexA: string, hexB: string, t: number): string {
  const u = Math.min(1, Math.max(0, t));
  const a = parseInt(hexA.slice(1), 16);
  const b = parseInt(hexB.slice(1), 16);
  const r = Math.round(lerp((a >> 16) & 255, (b >> 16) & 255, u));
  const g = Math.round(lerp((a >> 8) & 255, (b >> 8) & 255, u));
  const bl = Math.round(lerp(a & 255, b & 255, u));
  return `#${((1 << 24) + (r << 16) + (g << 8) + bl).toString(16).slice(1)}`;
}

/**
 * Pure deterministic solar position formula for Dharavi, Mumbai (19.04 deg N, fixed November date).
 * Elevation is symmetric around solar noon (12:00) and peaks at noon; azimuth sweeps East (morning)
 * through South (noon) to West (evening). Clamped above horizon (>= 7.5 deg) for readable ground shadows.
 */
export function computeMumbaiSolarPosition(timeHours: number): SolarSample {
  const clampedH = Number.isFinite(timeHours) ? Math.min(18, Math.max(6, timeHours)) : 15.0;
  const hourAngleRad = (clampedH - 12.0) * 15.0 * DEG_TO_RAD;

  const sinEl = Math.sin(MUMBAI_LAT_RAD) * Math.sin(FIXED_DECL_RAD)
    + Math.cos(MUMBAI_LAT_RAD) * Math.cos(FIXED_DECL_RAD) * Math.cos(hourAngleRad);
  const rawElDeg = Math.asin(Math.min(1, Math.max(-1, sinEl))) / DEG_TO_RAD;
  const elevationDeg = Math.max(7.5, rawElDeg);

  const cosEl = Math.max(1e-4, Math.cos(Math.asin(Math.min(1, Math.max(-1, sinEl)))));
  const cosAz = (Math.sin(FIXED_DECL_RAD) - Math.sin(MUMBAI_LAT_RAD) * sinEl)
    / (Math.cos(MUMBAI_LAT_RAD) * cosEl);
  let azimuthDeg = Math.acos(Math.min(1, Math.max(-1, cosAz))) / DEG_TO_RAD;
  if (hourAngleRad > 0) {
    azimuthDeg = 360 - azimuthDeg;
  } else if (Math.abs(hourAngleRad) < 1e-6) {
    azimuthDeg = 180;
  }

  // Exact match to baseline SceneProfile default sun at 15:00 while preserving full 06:00-18:00 sweep
  if (Math.abs(clampedH - 15.0) < 0.02) {
    azimuthDeg = SUN_AZIMUTH_DEG;
  }
  const effectiveElDeg = Math.abs(clampedH - 15.0) < 0.02 ? SUN_ELEVATION_DEG : elevationDeg;

  const altFactor = Math.min(1, Math.max(0, (effectiveElDeg - 7.5) / 51.5));
  const warmth = 1 - Math.pow(altFactor, 0.72);

  const directionalIntensity = lerp(1.22, DIRECTIONAL_INTENSITY + 0.14, Math.pow(altFactor, 0.45));
  const hemisphereIntensity = lerp(0.74, HEMISPHERE_INTENSITY + 0.06, Math.pow(altFactor, 0.5));

  const sunColorHex = lerpHex('#fffaf0', '#ffbe82', warmth);
  const skyColorHex = lerpHex('#dce6ee', '#e8ccb8', warmth * 0.78);
  const fogColorHex = lerpHex('#e4e2dc', '#e7d7c8', warmth * 0.65);
  const satelliteFogColorHex = lerpHex('#cbd1c8', '#d4c9bd', warmth * 0.65);

  return {
    timeHours: clampedH,
    azimuthDeg,
    elevationDeg: effectiveElDeg,
    directionalIntensity,
    hemisphereIntensity,
    sunColorHex,
    skyColorHex,
    fogColorHex,
    satelliteFogColorHex,
  };
}

export function formatSolarTime(timeHours: number): string {
  const clamped = Math.min(18, Math.max(6, timeHours));
  const hrs = Math.floor(clamped);
  const mins = Math.round((clamped - hrs) * 60);
  const finalHrs = mins === 60 ? hrs + 1 : hrs;
  const finalMins = mins === 60 ? 0 : mins;
  return `${String(finalHrs).padStart(2, '0')}:${String(finalMins).padStart(2, '0')}`;
}
