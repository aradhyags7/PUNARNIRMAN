import { describe, expect, it } from 'vitest';
import { resolveImageryProvider } from '../workspace/imageryProviders';
import type { SatelliteMetadata } from '../components/spatial/spatialTypes';

const bundledMeta: SatelliteMetadata = {
  acquisition_datetime: '2026-11-12T05:53:38+00:00',
  source_resolution_m: 10,
  image_path: 'satellite_rgb.png',
  coordinates: [
    [72.84, 19.05],
    [72.87, 19.05],
    [72.87, 19.02],
    [72.84, 19.02],
  ],
  attribution: 'Contains modified Copernicus Sentinel data 2026',
};

describe('resolveImageryProvider', () => {
  it('falls back to bundled Sentinel-2 when no high-res token is configured', () => {
    const resolved = resolveImageryProvider({ imageUrl: '/sat.png', metadata: bundledMeta }, {});
    expect(resolved?.kind).toBe('sentinel2');
    expect(resolved?.isHighRes).toBe(false);
    expect(resolved?.imageUrl).toBe('/sat.png');
  });

  it('selects MapTiler satellite when VITE_MAPTILER_KEY is provided', () => {
    const resolved = resolveImageryProvider(
      { imageUrl: '/sat.png', metadata: bundledMeta },
      { VITE_MAPTILER_KEY: 'demo-key-123' }
    );
    expect(resolved?.kind).toBe('maptiler');
    expect(resolved?.isHighRes).toBe(true);
    expect(resolved?.tileUrl).toContain('api.maptiler.com/tiles/satellite-v2');
  });

  it('selects Mapbox satellite when requested with VITE_MAPBOX_TOKEN', () => {
    const resolved = resolveImageryProvider(
      { imageUrl: '/sat.png', metadata: bundledMeta },
      { VITE_SATELLITE_PROVIDER: 'mapbox', VITE_MAPBOX_TOKEN: 'pk.test' }
    );
    expect(resolved?.kind).toBe('mapbox');
    expect(resolved?.isHighRes).toBe(true);
    expect(resolved?.tileUrl).toContain('mapbox.satellite');
  });
});
