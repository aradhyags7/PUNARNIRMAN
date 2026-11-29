import type { SatelliteMetadata } from './spatialTypes';

export const DHARAVI_CENTER: [number, number] = [72.855, 19.041];
export const DHARAVI_DEFAULT_ZOOM = 14;
const DHARAVI_ASSET_ROOT = '/data/processed/dharavi/';

export const SPATIAL_ASSET_PATHS = {
  boundary: `${DHARAVI_ASSET_ROOT}boundary.geojson`,
  blocks: `${DHARAVI_ASSET_ROOT}blocks.geojson`,
  buildings: `${DHARAVI_ASSET_ROOT}buildings_published_min.geojson`,
  roads: `${DHARAVI_ASSET_ROOT}roads.geojson`,
  contextBuildings: `${DHARAVI_ASSET_ROOT}context_buildings.geojson`,
  contextRoads: `${DHARAVI_ASSET_ROOT}context_roads.geojson`,
  contextRailways: `${DHARAVI_ASSET_ROOT}context_railways.geojson`,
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

/**
 * Strictly validates a positive finite numeric height in meters.
 * Rejects numeric strings, null, undefined, NaN, Infinity, zero, and negative values.
 */
export function parseStrictPositiveHeight(val: unknown): number | null {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) {
    return null;
  }
  return val;
}

/**
 * Strictly validates an optional base height in meters.
 * Omitted (undefined) normalizes to 0; explicit null, non-numeric, negative,
 * or values >= height_m are rejected.
 */
export function parseStrictBaseHeight(
  val: unknown,
  height: number
): number | null {
  if (val === undefined) return 0;
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0 || val >= height) {
    return null;
  }
  return val;
}

function isExtrudableGeometry(geom: unknown): boolean {
  if (!geom || typeof geom !== 'object') return false;
  const g = geom as { type?: unknown };
  return g.type === 'Polygon' || g.type === 'MultiPolygon';
}

/**
 * Partitions building footprints into flat (no valid height_m) and extrudable
 * (valid finite positive height_m and Polygon/MultiPolygon geometry).
 */
export function partitionBuildingFeatures(collection: GeoJsonFeatureCollection): {
  flat: GeoJsonFeatureCollection;
  extrudable: GeoJsonFeatureCollection;
} {
  const flatFeatures: GeoJsonFeatureCollection['features'] = [];
  const extrudableFeatures: GeoJsonFeatureCollection['features'] = [];

  for (const feat of collection.features) {
    const props = feat.properties ?? {};
    const height = parseStrictPositiveHeight(props.height_m);
    const baseHeight =
      height !== null ? parseStrictBaseHeight(props.base_height_m, height) : null;

    if (height !== null && baseHeight !== null && isExtrudableGeometry(feat.geometry)) {
      extrudableFeatures.push({
        ...feat,
        properties: {
          ...props,
          _validated_height_m: height,
          _validated_base_height_m: baseHeight,
        },
      });
    } else {
      flatFeatures.push(feat);
    }
  }

  return {
    flat: { type: 'FeatureCollection', features: flatFeatures },
    extrudable: { type: 'FeatureCollection', features: extrudableFeatures },
  };
}

function isNonEmptyString(val: unknown): val is string {
  return typeof val === 'string' && val.trim().length > 0;
}

/**
 * Atomically validates a scenario-derived proposed massing GeoJSON collection.
 * Rejects the entire collection if any feature has missing/invalid required properties,
 * duplicate massing_id, invalid geometry, or invalid height/base_height_m.
 */
export function validateProposedMassingCollection(raw: unknown): GeoJsonResult {
  if (!raw || typeof raw !== 'object') {
    return { status: 'invalid', error: 'Proposed massing payload must be an object.' };
  }
  const obj = raw as { type?: unknown; features?: unknown };
  if (obj.type !== 'FeatureCollection' || !Array.isArray(obj.features)) {
    return {
      status: 'invalid',
      error: 'Proposed massing must be a GeoJSON FeatureCollection.',
    };
  }

  const seenIds = new Set<string>();
  const validatedFeatures: GeoJsonFeatureCollection['features'] = [];

  for (let i = 0; i < obj.features.length; i++) {
    const feat = obj.features[i];
    if (!isValidFeature(feat)) {
      return {
        status: 'invalid',
        error: `Proposed massing feature at index ${i} is not a valid GeoJSON Feature.`,
      };
    }
    const f = feat as GeoJsonFeatureCollection['features'][number];
    if (!isExtrudableGeometry(f.geometry)) {
      return {
        status: 'invalid',
        error: `Proposed massing feature at index ${i} must be Polygon or MultiPolygon.`,
      };
    }
    const props = f.properties;
    if (!props) {
      return {
        status: 'invalid',
        error: `Proposed massing feature at index ${i} is missing properties.`,
      };
    }
    if (!isNonEmptyString(props.massing_id)) {
      return {
        status: 'invalid',
        error: `Proposed massing feature at index ${i} requires a non-empty massing_id.`,
      };
    }
    if (seenIds.has(props.massing_id)) {
      return {
        status: 'invalid',
        error: `Duplicate massing_id "${props.massing_id}" in proposed massing.`,
      };
    }
    seenIds.add(props.massing_id);

    const height = parseStrictPositiveHeight(props.height_m);
    if (height === null) {
      return {
        status: 'invalid',
        error: `Proposed massing "${props.massing_id}" has invalid height_m.`,
      };
    }
    const baseHeight = parseStrictBaseHeight(props.base_height_m, height);
    if (baseHeight === null) {
      return {
        status: 'invalid',
        error: `Proposed massing "${props.massing_id}" has invalid base_height_m.`,
      };
    }
    if (
      !isNonEmptyString(props.phase) ||
      !isNonEmptyString(props.status) ||
      !isNonEmptyString(props.evidence_class)
    ) {
      return {
        status: 'invalid',
        error: `Proposed massing "${props.massing_id}" requires phase, status, and evidence_class.`,
      };
    }

    validatedFeatures.push({
      ...f,
      properties: {
        ...props,
        _validated_height_m: height,
        _validated_base_height_m: baseHeight,
      },
    });
  }

  return {
    status: 'loaded',
    data: { type: 'FeatureCollection', features: validatedFeatures },
  };
}

/**
 * Resolves a stable feature ID and deduplication key from properties or top-level ID.
 * Unrelated features without any stable ID receive a unique per-hit dedupeKey so they
 * are never collapsed together.
 */
export function resolveStableFeatureId(
  layerId: 'blocks' | 'buildings' | 'proposed-massing',
  props: Record<string, unknown>,
  topLevelId: unknown,
  hitIndex: number
): { id: string; dedupeKey: string } {
  const propKey =
    layerId === 'blocks'
      ? props.block_id
      : layerId === 'proposed-massing'
        ? props.massing_id
        : props.building_id;

  if (typeof propKey === 'string' && propKey.trim().length > 0) {
    return { id: propKey, dedupeKey: `${layerId}:prop:${propKey}` };
  }
  if (typeof propKey === 'number' && Number.isFinite(propKey)) {
    const id = String(propKey);
    return { id, dedupeKey: `${layerId}:prop:${id}` };
  }
  if (typeof topLevelId === 'string' && topLevelId.trim().length > 0) {
    return { id: topLevelId, dedupeKey: `${layerId}:fid:${topLevelId}` };
  }
  if (typeof topLevelId === 'number' && Number.isFinite(topLevelId)) {
    const id = String(topLevelId);
    return { id, dedupeKey: `${layerId}:fid:${id}` };
  }
  return { id: `unidentified-${hitIndex}`, dedupeKey: `${layerId}:hit:${hitIndex}` };
}

/**
 * Builds a MapLibre filter expression that highlights the selected feature
 * whether it was identified by its property ID (string or numeric) or top-level
 * GeoJSON feature ID. Never matches empty string.
 */
export function buildSelectionHighlightFilter(
  layerId: 'blocks' | 'buildings' | 'proposed-massing',
  selected: { layerId: string; id: string } | null
): unknown[] {
  const propName =
    layerId === 'blocks'
      ? 'block_id'
      : layerId === 'proposed-massing'
        ? 'massing_id'
        : 'building_id';

  if (!selected || selected.layerId !== layerId || selected.id.trim().length === 0) {
    return ['==', ['get', propName], ''];
  }

  return [
    'any',
    ['==', ['to-string', ['get', propName]], selected.id],
    ['==', ['to-string', ['id']], selected.id],
  ];
}

/**
 * Computes [[minLng, minLat], [maxLng, maxLat]] from a validated GeoJSON FeatureCollection.
 */
export function computeGeoJsonBounds(
  collection: GeoJsonFeatureCollection
): [[number, number], [number, number]] | null {
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;

  const visitCoords = (coords: unknown): void => {
    if (!Array.isArray(coords) || coords.length === 0) return;
    if (typeof coords[0] === 'number' && typeof coords[1] === 'number') {
      minLng = Math.min(minLng, coords[0]);
      minLat = Math.min(minLat, coords[1]);
      maxLng = Math.max(maxLng, coords[0]);
      maxLat = Math.max(maxLat, coords[1]);
      return;
    }
    for (const item of coords) {
      visitCoords(item);
    }
  };

  const visitGeom = (geom: unknown): void => {
    if (!geom || typeof geom !== 'object') return;
    const g = geom as { type?: string; coordinates?: unknown; geometries?: unknown[] };
    if (g.type === 'GeometryCollection' && Array.isArray(g.geometries)) {
      for (const child of g.geometries) visitGeom(child);
      return;
    }
    visitCoords(g.coordinates);
  };

  for (const feat of collection.features) {
    visitGeom(feat.geometry);
  }

  if (!Number.isFinite(minLng) || !Number.isFinite(minLat)) {
    return null;
  }
  return [
    [minLng, minLat],
    [maxLng, maxLat],
  ];
}
