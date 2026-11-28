import type { SatelliteMetadata } from './spatialTypes';

export const DHARAVI_CENTER: [number, number] = [72.855, 19.041];
export const DHARAVI_DEFAULT_ZOOM = 14;
const DHARAVI_ASSET_ROOT = '/data/processed/dharavi/';

export const SPATIAL_ASSET_PATHS = {
  boundary: `${DHARAVI_ASSET_ROOT}boundary.geojson`,
  blocks: `${DHARAVI_ASSET_ROOT}blocks.geojson`,
  buildings: `${DHARAVI_ASSET_ROOT}buildings_published_min.geojson`,
  roads: `${DHARAVI_ASSET_ROOT}roads.geojson`,
  satelliteMetadata: `${DHARAVI_ASSET_ROOT}satellite_rgb.metadata.json`,
} as const;

export interface GeoJsonFeatureCollection {
  type: 'FeatureCollection';
  features: Array<{
    type: 'Feature';
    id?: string | number;
    geometry: unknown;
    properties: Record<string, unknown> | null;
  }>;
}

export type GeoJsonResult =
  | { status: 'loaded'; data: GeoJsonFeatureCollection }
  | { status: 'unavailable' | 'invalid'; error: string };

function isValidPosition(pos: unknown): pos is number[] {
  if (!Array.isArray(pos) || pos.length < 2) return false;
  if (!pos.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    return false;
  }
  const [lon, lat] = pos;
  return lon >= -180 && lon <= 180 && lat >= -90 && lat <= 90;
}

function isValidLine(coords: unknown): boolean {
  return Array.isArray(coords) && coords.length >= 2 && coords.every(isValidPosition);
}

function isValidRing(ring: unknown): boolean {
  if (!Array.isArray(ring) || ring.length < 4 || !ring.every(isValidPosition)) {
    return false;
  }
  const first = ring[0];
  const last = ring[ring.length - 1];
  return (
    first.length === last.length &&
    first.every((val, idx) => val === last[idx])
  );
}

export function isValidGeometry(geom: unknown): boolean {
  if (!geom || typeof geom !== 'object') return false;
  const g = geom as { type?: unknown; coordinates?: unknown; geometries?: unknown };
  switch (g.type) {
    case 'Point':
      return isValidPosition(g.coordinates);
    case 'MultiPoint':
      return Array.isArray(g.coordinates) && g.coordinates.length >= 1 && g.coordinates.every(isValidPosition);
    case 'LineString':
      return isValidLine(g.coordinates);
    case 'MultiLineString':
      return Array.isArray(g.coordinates) && g.coordinates.length >= 1 && g.coordinates.every(isValidLine);
    case 'Polygon':
      return Array.isArray(g.coordinates) && g.coordinates.length >= 1 && g.coordinates.every(isValidRing);
    case 'MultiPolygon':
      return (
        Array.isArray(g.coordinates) &&
        g.coordinates.length >= 1 &&
        g.coordinates.every(
          (poly) => Array.isArray(poly) && poly.length >= 1 && poly.every(isValidRing)
        )
      );
    case 'GeometryCollection':
      return (
        Array.isArray(g.geometries) &&
        g.geometries.length >= 1 &&
        g.geometries.every(isValidGeometry)
      );
    default:
      return false;
  }
}

export function isValidFeature(feat: unknown): boolean {
  if (!feat || typeof feat !== 'object') return false;
  const f = feat as {
    type?: unknown;
    id?: unknown;
    geometry?: unknown;
    properties?: unknown;
  };
  if (f.type !== 'Feature') return false;
  if (
    f.id !== undefined &&
    typeof f.id !== 'string' &&
    !(typeof f.id === 'number' && Number.isFinite(f.id))
  ) {
    return false;
  }
  if (
    f.properties !== null &&
    (typeof f.properties !== 'object' || Array.isArray(f.properties))
  ) {
    return false;
  }
  // Renderable spatial layers intentionally require non-null geometry.
  return isValidGeometry(f.geometry);
}

function isHtmlFallbackResponse(response: Response): boolean {
  const ct = response.headers.get('content-type')?.toLowerCase() ?? '';
  return ct.includes('text/html') || ct.includes('application/xhtml+xml');
}

export async function fetchGeoJsonLayer(
  url: string,
  signal?: AbortSignal
): Promise<GeoJsonResult> {
  let response: Response;
  try {
    response = await fetch(url, { signal });
  } catch {
    return { status: 'unavailable', error: 'Network error fetching dataset.' };
  }

  if (!response.ok) {
    return {
      status: 'unavailable',
      error: `Asset unavailable (HTTP ${response.status}).`,
    };
  }

  if (isHtmlFallbackResponse(response)) {
    return {
      status: 'unavailable',
      error: 'Asset not published or unavailable in this environment.',
    };
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    return { status: 'invalid', error: 'Malformed JSON in GeoJSON asset.' };
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    (parsed as { type?: unknown }).type !== 'FeatureCollection' ||
    !Array.isArray((parsed as { features?: unknown }).features)
  ) {
    return {
      status: 'invalid',
      error: 'Expected a valid GeoJSON FeatureCollection.',
    };
  }

  const features = (parsed as { features: unknown[] }).features;
  if (!features.every(isValidFeature)) {
    return {
      status: 'invalid',
      error: 'GeoJSON contains invalid features or unsupported geometry.',
    };
  }

  return {
    status: 'loaded',
    data: parsed as GeoJsonFeatureCollection,
  };
}

export type SatelliteResult =
  | { status: 'loaded'; metadata: SatelliteMetadata; imageUrl: string }
  | { status: 'unavailable' | 'invalid'; error: string };

const SAFE_IMAGE_NAME = /^[a-zA-Z0-9._-]+\.(png|jpg|jpeg|webp)$/i;

export function validateSatelliteMetadata(parsed: unknown): SatelliteResult {
  const meta = parsed as Partial<SatelliteMetadata> | null;
  if (
    !meta ||
    typeof meta.image_path !== 'string' ||
    !meta.image_path.trim() ||
    !Array.isArray(meta.coordinates) ||
    meta.coordinates.length !== 4 ||
    !meta.coordinates.every(isValidPosition)
  ) {
    return {
      status: 'invalid',
      error: 'Invalid satellite image_path or 4-corner coordinates.',
    };
  }

  const rawPath = meta.image_path.trim();
  if (
    rawPath.includes('..') ||
    rawPath.includes('\\') ||
    rawPath.includes('?') ||
    rawPath.includes('#') ||
    /%2f|%5c/i.test(rawPath) ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawPath) ||
    rawPath.startsWith('//')
  ) {
    return { status: 'invalid', error: 'Unsafe satellite image path.' };
  }

  // Accept either the exact Dharavi asset path or a basename-only filename.
  const fileName = rawPath.startsWith(DHARAVI_ASSET_ROOT)
    ? rawPath.slice(DHARAVI_ASSET_ROOT.length)
    : rawPath.includes('/')
      ? ''
      : rawPath;

  if (!SAFE_IMAGE_NAME.test(fileName)) {
    return { status: 'invalid', error: 'Unsupported satellite image filename.' };
  }

  return {
    status: 'loaded',
    metadata: meta as SatelliteMetadata,
    imageUrl: `${DHARAVI_ASSET_ROOT}${fileName}`,
  };
}

export async function fetchSatelliteMetadata(
  url: string,
  signal?: AbortSignal
): Promise<SatelliteResult> {
  let response: Response;
  try {
    response = await fetch(url, { signal });
  } catch {
    return { status: 'unavailable', error: 'Network error fetching metadata.' };
  }

  if (!response.ok) {
    return {
      status: 'unavailable',
      error: `Metadata unavailable (HTTP ${response.status}).`,
    };
  }

  if (isHtmlFallbackResponse(response)) {
    return {
      status: 'unavailable',
      error: 'Satellite metadata not published or unavailable in this environment.',
    };
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    return { status: 'invalid', error: 'Malformed satellite metadata JSON.' };
  }

  return validateSatelliteMetadata(parsed);
}
