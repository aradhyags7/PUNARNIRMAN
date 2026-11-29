import type { SatelliteMetadata } from '../components/spatial/spatialTypes';

export type ImageryProviderKind = 'sentinel2' | 'maptiler' | 'mapbox' | 'custom';

export interface ResolvedImagerySource {
  kind: ImageryProviderKind;
  label: string;
  attribution: string;
  isHighRes: boolean;
  tileUrl?: string;
  maxZoom: number;
  imageUrl?: string;
  coordinates?: [[number, number], [number, number], [number, number], [number, number]];
  credentialHint?: string;
}

export function resolveImageryProvider(
  bundled: { imageUrl: string; metadata: SatelliteMetadata } | null,
  env: Record<string, string | undefined> = import.meta.env as Record<string, string | undefined>
): ResolvedImagerySource | null {
  const requested = (env.VITE_SATELLITE_PROVIDER ?? '').trim().toLowerCase();
  const maptilerKey = (env.VITE_MAPTILER_KEY ?? '').trim();
  const mapboxToken = (env.VITE_MAPBOX_TOKEN ?? '').trim();
  const customUrl = (env.VITE_SATELLITE_TILE_URL ?? '').trim();
  const customAttribution = (env.VITE_SATELLITE_ATTRIBUTION ?? '').trim();

  if ((requested === 'maptiler' || (!requested && maptilerKey)) && maptilerKey) {
    return {
      kind: 'maptiler',
      label: 'MapTiler Satellite',
      attribution: '© MapTiler © OpenStreetMap contributors',
      isHighRes: true,
      tileUrl: `https://api.maptiler.com/tiles/satellite-v2/{z}/{x}/{y}.jpg?key=${encodeURIComponent(maptilerKey)}`,
      maxZoom: 20,
    };
  }

  if ((requested === 'mapbox' || (!requested && mapboxToken)) && mapboxToken) {
    return {
      kind: 'mapbox',
      label: 'Mapbox Satellite',
      attribution: '© Mapbox © Maxar',
      isHighRes: true,
      tileUrl: `https://api.mapbox.com/v4/mapbox.satellite/{z}/{x}/{y}@2x.jpg90?access_token=${encodeURIComponent(mapboxToken)}`,
      maxZoom: 20,
    };
  }

  if ((requested === 'custom' || (!requested && customUrl)) && customUrl) {
    return {
      kind: 'custom',
      label: 'Configured satellite tiles',
      attribution: customAttribution || 'Configured licensed satellite provider',
      isHighRes: true,
      tileUrl: customUrl,
      maxZoom: 20,
    };
  }

  if (!bundled) {
    return null;
  }

  return {
    kind: 'sentinel2',
    label: `Copernicus Sentinel-2 (${bundled.metadata.source_resolution_m ?? 10} m bundled)`,
    attribution: bundled.metadata.attribution ?? 'Contains modified Copernicus Sentinel data 2026',
    isHighRes: false,
    imageUrl: bundled.imageUrl,
    coordinates: bundled.metadata.coordinates,
    maxZoom: 18,
    credentialHint: 'Configure VITE_MAPTILER_KEY or VITE_MAPBOX_TOKEN for sub-metre satellite tiles.',
  };
}
