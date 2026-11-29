import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildSelectionHighlightFilter,
  fetchGeoJsonLayer,
  fetchSatelliteMetadata,
  isValidFeature,
  isValidGeometry,
  parseStrictBaseHeight,
  parseStrictPositiveHeight,
  partitionBuildingFeatures,
  resolveStableFeatureId,
  validateProposedMassingCollection,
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

describe('M2.2 strict height, partitioning, proposed massing, and stable identity', () => {
  const poly = {
    type: 'Polygon',
    coordinates: [
      [
        [72.85, 19.04],
        [72.86, 19.04],
        [72.86, 19.05],
        [72.85, 19.04],
      ],
    ],
  };

  it('rejects non-numeric, null, NaN, Infinity, zero, and negative heights', () => {
    expect(parseStrictPositiveHeight('10')).toBeNull();
    expect(parseStrictPositiveHeight(null)).toBeNull();
    expect(parseStrictPositiveHeight(undefined)).toBeNull();
    expect(parseStrictPositiveHeight(NaN)).toBeNull();
    expect(parseStrictPositiveHeight(Infinity)).toBeNull();
    expect(parseStrictPositiveHeight(0)).toBeNull();
    expect(parseStrictPositiveHeight(-5)).toBeNull();
    expect(parseStrictPositiveHeight(12.5)).toBe(12.5);
  });

  it('normalizes omitted base_height_m to 0 and rejects invalid base heights', () => {
    expect(parseStrictBaseHeight(undefined, 15)).toBe(0);
    expect(parseStrictBaseHeight(3, 15)).toBe(3);
    expect(parseStrictBaseHeight(null, 15)).toBeNull();
    expect(parseStrictBaseHeight('0', 15)).toBeNull();
    expect(parseStrictBaseHeight(-1, 15)).toBeNull();
    expect(parseStrictBaseHeight(15, 15)).toBeNull();
    expect(parseStrictBaseHeight(20, 15)).toBeNull();
  });

  it('partitions building footprints into flat and extrudable without inventing heights', () => {
    const res = partitionBuildingFeatures({
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', geometry: poly, properties: { building_id: 'b1' } },
        { type: 'Feature', geometry: poly, properties: { building_id: 'b2', height_m: '10' } },
        { type: 'Feature', geometry: poly, properties: { building_id: 'b3', height_m: 14 } },
      ],
    });
    expect(res.flat.features).toHaveLength(2);
    expect(res.extrudable.features).toHaveLength(1);
    expect(res.extrudable.features[0].properties?._validated_height_m).toBe(14);
    expect(res.extrudable.features[0].properties?._validated_base_height_m).toBe(0);
  });

  it('atomically validates proposed massing and rejects invalid or duplicate features', () => {
    const valid = validateProposedMassingCollection({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: poly,
          properties: {
            massing_id: 'm1',
            height_m: 24,
            phase: 'Phase 1',
            status: 'conceptual',
            evidence_class: 'scenario-derived',
          },
        },
      ],
    });
    expect(valid.status).toBe('loaded');

    const dup = validateProposedMassingCollection({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: poly,
          properties: {
            massing_id: 'm1',
            height_m: 24,
            phase: 'Phase 1',
            status: 'conceptual',
            evidence_class: 'scenario-derived',
          },
        },
        {
          type: 'Feature',
          geometry: poly,
          properties: {
            massing_id: 'm1',
            height_m: 18,
            phase: 'Phase 2',
            status: 'conceptual',
            evidence_class: 'scenario-derived',
          },
        },
      ],
    });
    expect(dup.status).toBe('invalid');
  });

  it('resolves stable property IDs and never collapses unrelated unidentified features', () => {
    const a = resolveStableFeatureId('buildings', { building_id: 'b-101' }, undefined, 0);
    const b = resolveStableFeatureId('proposed-massing', { massing_id: 'm-1' }, undefined, 1);
    const u0 = resolveStableFeatureId('buildings', {}, undefined, 0);
    const u1 = resolveStableFeatureId('buildings', {}, undefined, 1);

    expect(a.id).toBe('b-101');
    expect(b.id).toBe('m-1');
    expect(u0.dedupeKey).not.toBe(u1.dedupeKey);
  });

  it('handles numeric and top-level IDs consistently in selection and highlight filters', () => {
    const numProp = resolveStableFeatureId('buildings', { building_id: 42 }, undefined, 0);
    const topLevel = resolveStableFeatureId('buildings', {}, 99, 1);
    const proposed = resolveStableFeatureId('proposed-massing', { massing_id: 7 }, undefined, 2);

    expect(numProp.id).toBe('42');
    expect(topLevel.id).toBe('99');
    expect(proposed.id).toBe('7');

    const bFilter = buildSelectionHighlightFilter('buildings', {
      layerId: 'buildings',
      id: '99',
    });
    expect(bFilter).toEqual([
      'any',
      ['==', ['to-string', ['get', 'building_id']], '99'],
      ['==', ['to-string', ['id']], '99'],
    ]);

    const emptyFilter = buildSelectionHighlightFilter('proposed-massing', {
      layerId: 'proposed-massing',
      id: '',
    });
    expect(emptyFilter).toEqual(['==', ['get', 'massing_id'], '']);
  });
});
