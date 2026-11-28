import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchGeoJsonLayer,
  fetchSatelliteMetadata,
  isValidFeature,
  isValidGeometry,
  validateSatelliteMetadata,
} from '../components/spatial/spatialData';

describe('spatialData GeoJSON validation', () => {
  it('accepts valid Polygon and MultiPolygon geometry', () => {
    const ring = [
      [72.85, 19.04],
      [72.86, 19.04],
      [72.86, 19.05],
      [72.85, 19.04],
    ];
    expect(isValidGeometry({ type: 'Polygon', coordinates: [ring] })).toBe(true);
    expect(
      isValidGeometry({ type: 'MultiPolygon', coordinates: [[ring]] })
    ).toBe(true);
  });

  it('rejects invalid coordinate nesting and non-finite/out-of-range coordinates', () => {
    expect(isValidGeometry({ type: 'Point', coordinates: [190, 19] })).toBe(false);
    expect(isValidGeometry({ type: 'Point', coordinates: [72.85, -95] })).toBe(false);
    expect(isValidGeometry({ type: 'Point', coordinates: [NaN, 19] })).toBe(false);
    expect(
      isValidGeometry({ type: 'Polygon', coordinates: [[72.85, 19.04]] })
    ).toBe(false);
  });

  it('rejects unclosed polygon rings', () => {
    const unclosed = [
      [72.85, 19.04],
      [72.86, 19.04],
      [72.86, 19.05],
      [72.85, 19.05],
    ];
    expect(isValidGeometry({ type: 'Polygon', coordinates: [unclosed] })).toBe(
      false
    );
  });

  it('rejects invalid GeometryCollections', () => {
    expect(
      isValidGeometry({ type: 'GeometryCollection', geometries: [] })
    ).toBe(false);
    expect(
      isValidGeometry({
        type: 'GeometryCollection',
        geometries: [{ type: 'Point', coordinates: [200, 10] }],
      })
    ).toBe(false);
  });

  it('validates Feature properties and optional id', () => {
    const geom = { type: 'Point', coordinates: [72.855, 19.041] };
    expect(
      isValidFeature({ type: 'Feature', id: 'b1', geometry: geom, properties: {} })
    ).toBe(true);
    expect(
      isValidFeature({ type: 'Feature', geometry: geom, properties: null })
    ).toBe(true);
    expect(
      isValidFeature({ type: 'Feature', geometry: geom, properties: [] })
    ).toBe(false);
    expect(
      isValidFeature({ type: 'Feature', id: NaN, geometry: geom, properties: {} })
    ).toBe(false);
  });

  it('supports valid 3D positions and rejects non-finite or mismatched 3D ring closure', () => {
    const valid3DRing = [
      [72.85, 19.04, 10],
      [72.86, 19.04, 10],
      [72.86, 19.05, 12],
      [72.85, 19.04, 10],
    ];
    expect(isValidGeometry({ type: 'Polygon', coordinates: [valid3DRing] })).toBe(true);

    expect(isValidGeometry({ type: 'Point', coordinates: [72.85, 19.04, NaN] })).toBe(false);

    const mismatched3DRing = [
      [72.85, 19.04, 10],
      [72.86, 19.04, 10],
      [72.86, 19.05, 12],
      [72.85, 19.04, 99],
    ];
    expect(isValidGeometry({ type: 'Polygon', coordinates: [mismatched3DRing] })).toBe(false);
  });
});

describe('validateSatelliteMetadata', () => {
  const validCoords = [
    [72.84, 19.05],
    [72.87, 19.05],
    [72.87, 19.03],
    [72.84, 19.03],
  ];

  it('accepts valid local Dharavi image path and 4-corner coordinates', () => {
    const res = validateSatelliteMetadata({
      image_path: '/data/processed/dharavi/satellite_rgb.png',
      coordinates: validCoords,
      attribution: 'Copernicus Sentinel-2',
    });
    expect(res.status).toBe('loaded');
    if (res.status === 'loaded') {
      expect(res.imageUrl).toBe('/data/processed/dharavi/satellite_rgb.png');
    }
  });

  it('rejects unsafe image paths and out-of-range coordinates', () => {
    expect(
      validateSatelliteMetadata({
        image_path: 'https://evil.example/sat.png',
        coordinates: validCoords,
      }).status
    ).toBe('invalid');

    expect(
      validateSatelliteMetadata({
        image_path: '../secret.png',
        coordinates: validCoords,
      }).status
    ).toBe('invalid');

    expect(
      validateSatelliteMetadata({
        image_path: '/other/dir/satellite_rgb.png',
        coordinates: validCoords,
      }).status
    ).toBe('invalid');

    expect(
      validateSatelliteMetadata({
        image_path: 'satellite_rgb.png?cache=1',
        coordinates: validCoords,
      }).status
    ).toBe('invalid');

    expect(
      validateSatelliteMetadata({
        image_path: 'satellite_rgb.png#frag',
        coordinates: validCoords,
      }).status
    ).toBe('invalid');

    expect(
      validateSatelliteMetadata({
        image_path: 'dir\\satellite_rgb.png',
        coordinates: validCoords,
      }).status
    ).toBe('invalid');

    expect(
      validateSatelliteMetadata({
        image_path: 'dir%2fsatellite_rgb.png',
        coordinates: validCoords,
      }).status
    ).toBe('invalid');

    expect(
      validateSatelliteMetadata({
        image_path: 'satellite_rgb.png',
        coordinates: [
          [72.84, 19.05],
          [72.87, 19.05],
          [72.87, 19.03],
          [200, 19.03],
        ],
      }).status
    ).toBe('invalid');
  });
});

describe('fetchGeoJsonLayer and fetchSatelliteMetadata fallback handling', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('classifies 200 OK text/html fallback as unavailable for GeoJSON', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<!doctype html><html></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    );
    const res = await fetchGeoJsonLayer('/data/processed/dharavi/blocks.geojson');
    expect(res.status).toBe('unavailable');
  });

  it('classifies 200 OK text/html fallback as unavailable for satellite metadata', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<!doctype html><html></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })
    );
    const res = await fetchSatelliteMetadata(
      '/data/processed/dharavi/satellite_rgb.metadata.json'
    );
    expect(res.status).toBe('unavailable');
  });

  it('classifies HTTP 404 as unavailable', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('Not Found', { status: 404 })
    );
    const res = await fetchGeoJsonLayer('/data/processed/dharavi/blocks.geojson');
    expect(res.status).toBe('unavailable');
  });

  it('loads valid GeoJSON responses', async () => {
    const fc = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [72.855, 19.041] },
          properties: { block_id: 'B1' },
        },
      ],
    };
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(fc), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const res = await fetchGeoJsonLayer('/data/processed/dharavi/blocks.geojson');
    expect(res.status).toBe('loaded');
  });

  it('classifies malformed JSON as invalid', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{not-json', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const res = await fetchGeoJsonLayer('/data/processed/dharavi/blocks.geojson');
    expect(res.status).toBe('invalid');
  });

  it('classifies valid JSON with invalid GeoJSON structure as invalid', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ type: 'NotAFeatureCollection' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const res = await fetchGeoJsonLayer('/data/processed/dharavi/blocks.geojson');
    expect(res.status).toBe('invalid');
  });

  it('classifies rejected fetch as unavailable with network error message', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network down'));
    const res = await fetchGeoJsonLayer('/data/processed/dharavi/blocks.geojson');
    expect(res.status).toBe('unavailable');
    if (res.status !== 'loaded') {
      expect(res.error.toLowerCase()).toContain('network');
    }
  });

  it('classifies malformed satellite metadata JSON as invalid', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{bad-json', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const res = await fetchSatelliteMetadata(
      '/data/processed/dharavi/satellite_rgb.metadata.json'
    );
    expect(res.status).toBe('invalid');
  });
});
