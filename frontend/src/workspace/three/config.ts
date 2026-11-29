export const USE_THREE_BUILDINGS = true;

// Procedural sun & lighting constants (late-afternoon sun ~38 deg elevation from SW)
export const SUN_AZIMUTH_DEG = 235;
export const SUN_ELEVATION_DEG = 38;
export const DEFAULT_SUN_TIME_HOURS = 15.0; // ~15:00 local Mumbai solar angle
export const SHADOW_OPACITY = 0.34;
export const HEMISPHERE_INTENSITY = 0.92;
export const DIRECTIONAL_INTENSITY = 1.65;
export const TONE_MAPPING_EXPOSURE = 1.10;
export const ENABLE_SHADOWS_DEFAULT = true;
export const DEFAULT_SHADOW_MAP_SIZE = 2048;

export const FOG_COLORS: Record<'satellite' | 'massing' | 'construction', string> = {
  massing: '#e4e2dc',
  satellite: '#cbd1c8',
  construction: '#e4e2dc',
};

// Camera clipping prevention limits
export const CAMERA_MIN_ZOOM = 13.5;
export const CAMERA_MAX_ZOOM = 19.0;
export const CAMERA_MAX_PITCH = 65;

// Cleared-block paver phase tinting constants (matches legend & Gantt colors)
export const PHASE_TINT_ACTIVE_HEX = '#d4923a';
export const PHASE_TINT_ACTIVE_MIX = 0.42;
export const PHASE_TINT_COMPLETE_HEX = '#62a796';
export const PHASE_TINT_COMPLETE_MIX = 0.38;

// Ground ambient occlusion constants
export const GROUND_AO_STRENGTH = 0.48;
export const GROUND_AO_RADIUS_M = 4.0;
export const GROUND_AO_MAX_DIM_PX = 4096;

// Satellite 10 m Sentinel-2 tonal wash constants
export const SATELLITE_RASTER_OPACITY = 0.55;
export const SATELLITE_RASTER_SATURATION = -0.35;
export const SATELLITE_RASTER_CONTRAST = 0.14;

export function computeSatelliteTiltPaint(pitchDeg: number): { opacity: number; saturation: number } {
  if (pitchDeg <= 25) {
    return { opacity: SATELLITE_RASTER_OPACITY, saturation: SATELLITE_RASTER_SATURATION };
  }
  const t = Math.min(1, Math.max(0, (pitchDeg - 25) / 40));
  return {
    opacity: Number((SATELLITE_RASTER_OPACITY + (0.15 - SATELLITE_RASTER_OPACITY) * t).toFixed(3)),
    saturation: Number((SATELLITE_RASTER_SATURATION + (-0.85 - SATELLITE_RASTER_SATURATION) * t).toFixed(3)),
  };
}

// Procedural facade & roof-prop constants
export const FACADE_WINDOW_CELL_W_M = 1.35;
export const FACADE_DETAIL_FADE_START_M = 240;
export const FACADE_DETAIL_FADE_END_M = 480;
export const PROP_CULL_DISTANCE_M = 850;
export const PROP_MAX_WATER_TANKS = 120;
export const PROP_MIN_INSET_M = 0.6;

export const PROCEDURAL_DETAIL_ASSUMPTIONS =
  'Facade windows/doors and rooftop props (water tanks, vents, dishes) are procedural and illustrative (derived deterministically from building ID), not surveyed.';

// Concept tower procedural constants
export const TOWER_FLOOR_HEIGHT_M = 3.2;
export const TOWER_PODIUM_FLOORS = 2;
export const TOWER_SETBACK_INSET_M = 1.8;
export const TOWER_SETBACK_MIN_AREA_RATIO = 0.4;
export const TOWER_SLAB_LIP_HEIGHT_M = 0.25;
export const TOWER_SLAB_LIP_DEPTH_M = 0.15;
export const TOWER_PARAPET_HEIGHT_M = 0.9;
export const TOWER_PARAPET_WIDTH_M = 0.28;
export const TOWER_PLANT_HEIGHT_M = 2.4;
export const TOWER_EMISSIVE_WINDOW_GLOW = false;

export const CONCEPT_TOWER_ASSUMPTIONS =
  'Concept towers are illustrative massing generated from planned envelopes (height from the configured envelope), not an architectural design.';

export const TOWER_PALETTE_BEFORE = {
  concrete: '#ebe8df',
  massing: '#d8d5cc',
  slabLip: '#cfc9bd',
  glassDeep: '#18242e',
  glassSky: '#52738f',
  plantBox: '#c7c1b6',
} as const;

export const TOWER_PALETTE_AFTER = {
  concrete: '#f5f2eb',
  massing: '#d8d5cc',
  slabLip: '#faf8f3',
  groundBand: '#4c5157',
  glassDeep: '#112c47',
  glassSky: '#639ec9',
  canopy: '#3b4248',
  accents: ['#3b7d72', '#b86842', '#4c6d8c', '#8c7a4e'] as const,
} as const;

// Step 7 cleared-block ground, landscaping, and uncovered ground constants
export const LANDSCAPING_MAX_TREES = 180;
export const LANDSCAPING_MAX_SHRUBS = 220;
export const LANDSCAPING_TOWER_MARGIN_M = 3.0;
export const LANDSCAPING_EDGE_MARGIN_M = 2.0;

export const STEP7_GROUND_AND_LANDSCAPING_ASSUMPTIONS =
  'Cleared-block pavers, tower aprons, trees/shrubs, and open mineral ground styling are procedural and illustrative; uncovered ground reflects no surveyed land use.';

export const ABOUT_3D_SURVEYED_DATA = [
  ['Building footprints', 'Google Open Buildings V3 detections clipped to the study area (1,785 polygons).'],
  ['Road geometry & class', 'OpenStreetMap highway centerlines and highway classification (20 ways).'],
  ['Study boundary & blocks', 'Published SRA 2016 Kumbhar Wada cluster geometry and 15 equal-area partitions.'],
  ['Satellite imagery', 'Bundled 10 m Copernicus Sentinel-2 true-color scene.'],
] as const;

export const ABOUT_3D_ILLUSTRATIVE_DATA = [
  ['Existing heights & roofs', 'Deterministic 1–3 storey heights, pitched/parapet roofs, and muted colors (no surveyed building height data).'],
  ['Facades & roof props', PROCEDURAL_DETAIL_ASSUMPTIONS],
  ['Concept towers', CONCEPT_TOWER_ASSUMPTIONS],
  ['Ground & landscaping', STEP7_GROUND_AND_LANDSCAPING_ASSUMPTIONS],
] as const;

export interface ThreeLayerToggles {
  shadows: boolean;
  facadeDetail: boolean;
  roofProps: boolean;
  landscaping: boolean;
  groundShading: boolean;
}

export const DEFAULT_THREE_LAYER_TOGGLES: ThreeLayerToggles = {
  shadows: true,
  facadeDetail: true,
  roofProps: true,
  landscaping: true,
  groundShading: true,
};

export function isLowQualityRequested(
  search = typeof window !== 'undefined' ? window.location.search : '',
): boolean {
  return new URLSearchParams(search).get('quality') === 'low';
}

export function getExplicitQualityParam(
  search = typeof window !== 'undefined' ? window.location.search : '',
): 'low' | 'high' | null {
  const q = new URLSearchParams(search).get('quality');
  if (q === 'low' || q === 'high') return q;
  return null;
}

export function parseThreeLayerToggles(
  search = typeof window !== 'undefined' ? window.location.search : '',
): ThreeLayerToggles {
  if (isLowQualityRequested(search)) {
    return {
      shadows: false,
      facadeDetail: false,
      roofProps: false,
      landscaping: false,
      groundShading: false,
    };
  }
  const params = new URLSearchParams(search);
  const flag = (key: string, fallback = true): boolean => {
    const val = params.get(key);
    if (val === '0' || val === 'false') return false;
    if (val === '1' || val === 'true') return true;
    return fallback;
  };
  return {
    shadows: flag('shadows', true),
    facadeDetail: flag('facade', true),
    roofProps: flag('props', true),
    landscaping: flag('trees', true),
    groundShading: flag('ground', true),
  };
}

export function writeThreeLayerTogglesToSearch(
  toggles: ThreeLayerToggles,
  search = typeof window !== 'undefined' ? window.location.search : '',
): string {
  const params = new URLSearchParams(search);
  const setOrDel = (key: string, enabled: boolean) => {
    if (enabled) params.delete(key);
    else params.set(key, '0');
  };
  setOrDel('shadows', toggles.shadows);
  setOrDel('facade', toggles.facadeDetail);
  setOrDel('props', toggles.roofProps);
  setOrDel('trees', toggles.landscaping);
  setOrDel('ground', toggles.groundShading);
  const str = params.toString();
  return str ? `?${str}` : '';
}
