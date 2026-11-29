import { useEffect, useRef } from 'react';
import * as maplibregl from 'maplibre-gl';
import type { Map as MapInstance } from 'maplibre-gl';
import type { Theme } from '../../hooks/useTheme';
import {
  DHARAVI_CENTER,
  DHARAVI_DEFAULT_ZOOM,
  SPATIAL_ASSET_PATHS,
  buildSelectionHighlightFilter,
  computeGeoJsonBounds,
  fetchGeoJsonLayer,
  fetchSatelliteMetadata,
  partitionBuildingFeatures,
  resolveStableFeatureId,
  validateProposedMassingCollection,
} from './spatialData';
import type {
  CameraPreset,
  MapViewportInfo,
  SelectedFeature,
  SpatialLayerId,
  SpatialLayerState,
} from './spatialTypes';

interface SpatialCanvasProps {
  theme: Theme;
  cameraPreset: CameraPreset;
  resetSignal: number;
  layers: SpatialLayerState[];
  selected: SelectedFeature | null;
  proposedMassing?: unknown;
  onLayerUpdate: (
    id: SpatialLayerId,
    patch: Partial<SpatialLayerState>
  ) => void;
  onSelectFeatures: (
    primary: SelectedFeature | null,
    candidates: SelectedFeature[]
  ) => void;
  onViewportChange: (info: MapViewportInfo) => void;
}

const BG_BY_THEME: Record<Theme, string> = {
  light: '#EAE8E1',
  dark: '#171B19',
};

const LAYER_MAP_IDS: Record<SpatialLayerId, string[]> = {
  satellite: ['satellite-layer'],
  boundary: ['boundary-outline'],
  roads: ['roads-line'],
  blocks: ['blocks-fill', 'blocks-outline', 'blocks-selected'],
  buildings: [
    'buildings-fill',
    'buildings-selected',
    'buildings-extrusion',
    'buildings-extrusion-selected',
  ],
  'proposed-massing': [
    'proposed-massing-extrusion',
    'proposed-massing-selected',
  ],
};

export function SpatialCanvas({
  theme,
  cameraPreset,
  resetSignal,
  layers,
  selected,
  proposedMassing,
  onLayerUpdate,
  onSelectFeatures,
  onViewportChange,
}: SpatialCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapInstance | null>(null);
  const boundaryBoundsRef = useRef<[[number, number], [number, number]] | null>(null);
  const cameraPresetRef = useRef(cameraPreset);
  const layersRef = useRef(layers);
  const onLayerUpdateRef = useRef(onLayerUpdate);
  const onSelectRef = useRef(onSelectFeatures);
  const onViewportRef = useRef(onViewportChange);

  cameraPresetRef.current = cameraPreset;
  layersRef.current = layers;
  onLayerUpdateRef.current = onLayerUpdate;
  onSelectRef.current = onSelectFeatures;
  onViewportRef.current = onViewportChange;

  useEffect(() => {
    const container = containerRef.current;
    if (!container || mapRef.current) return;

    const controller = new AbortController();
    const instance = new maplibregl.Map({
      container,
      center: DHARAVI_CENTER,
      zoom: DHARAVI_DEFAULT_ZOOM,
      minZoom: 12,
      maxZoom: 20,
      pitch: 0,
      bearing: 0,
      maxPitch: 75,
      style: {
        version: 8,
        light: {
          anchor: 'viewport',
          color: '#ffffff',
          intensity: 0.35,
        },
        sources: {},
        layers: [
          {
            id: 'bg',
            type: 'background',
            paint: { 'background-color': BG_BY_THEME[theme] },
          },
        ],
      },
    });

    mapRef.current = instance;
    instance.addControl(
      new maplibregl.NavigationControl({
        showCompass: true,
        visualizePitch: true,
      }),
      'top-right'
    );

    const resizeObserver = new ResizeObserver(() => {
      instance.resize();
    });
    resizeObserver.observe(container);

    const emitViewport = () => {
      const center = instance.getCenter();
      onViewportRef.current({
        lng: center.lng,
        lat: center.lat,
        zoom: instance.getZoom(),
        pitch: instance.getPitch(),
        bearing: instance.getBearing(),
      });
    };

    if (import.meta.env.DEV) {
      instance.on('error', (e) => {
        console.error('[SpatialCanvas:MapLibreError]', e?.error ?? e);
      });
    }

    instance.on('moveend', emitViewport);

    instance.on('load', () => {
      if (controller.signal.aborted) return;
      emitViewport();

      if (cameraPresetRef.current === 'perspective') {
        instance.easeTo({ pitch: 48, bearing: -20, duration: 0 });
      }

      const rollbackLayer = (sourceId: string, layerIds: string[]) => {
        for (const lid of layerIds) {
          if (instance.getLayer(lid)) instance.removeLayer(lid);
        }
        if (instance.getSource(sourceId)) instance.removeSource(sourceId);
      };

      const getVisibility = (id: SpatialLayerId): 'visible' | 'none' => {
        const found = layersRef.current.find((l) => l.id === id);
        return found?.visible === false ? 'none' : 'visible';
      };

      const CANONICAL_LAYER_ORDER = [
        'satellite-layer',
        'roads-line',
        'blocks-fill',
        'blocks-outline',
        'blocks-selected',
        'buildings-fill',
        'buildings-selected',
        'buildings-extrusion',
        'buildings-extrusion-selected',
        'boundary-outline',
        'proposed-massing-extrusion',
        'proposed-massing-selected',
      ];

      const getBeforeId = (targetId: string): string | undefined => {
        const idx = CANONICAL_LAYER_ORDER.indexOf(targetId);
        if (idx === -1) return undefined;
        for (let i = idx + 1; i < CANONICAL_LAYER_ORDER.length; i++) {
          const candidate = CANONICAL_LAYER_ORDER[i];
          if (instance.getLayer(candidate)) return candidate;
        }
        return undefined;
      };

      let pendingLoaders = 5;
      let diagnosticsEmitted = false;
      let fallbackTimer: number | undefined;

      const VECTOR_SOURCES = ['roads', 'blocks', 'buildings', 'boundary'] as const;

      const cleanupDiag = () => {
        instance.off('render', checkAndEmit);
        instance.off('sourcedata', checkAndEmit);
        if (fallbackTimer !== undefined) {
          window.clearTimeout(fallbackTimer);
          fallbackTimer = undefined;
        }
      };

      const emitDiagnostics = (reason: 'sources-loaded' | 'timeout-fallback') => {
        if (diagnosticsEmitted || controller.signal.aborted) return;
        diagnosticsEmitted = true;
        cleanupDiag();
        const styleLayers = instance.getStyle()?.layers ?? [];
        const sources = ['satellite', 'roads', 'blocks', 'buildings', 'boundary'].map(
          (id) => ({
            id,
            exists: Boolean(instance.getSource(id)),
            loaded: instance.getSource(id) ? instance.isSourceLoaded(id) : false,
          })
        );
        const layerInfo = CANONICAL_LAYER_ORDER.map((id) => ({
          id,
          exists: Boolean(instance.getLayer(id)),
          styleIndex: styleLayers.findIndex((l) => l.id === id),
          visibility: instance.getLayer(id)
            ? (instance.getLayoutProperty(id, 'visibility') ?? 'visible')
            : null,
        }));
        const baseLayers = ['roads-line', 'blocks-fill', 'buildings-fill', 'boundary-outline'];
        const renderedCounts: Record<string, number> = {};
        let totalRendered = 0;
        for (const id of baseLayers) {
          const count = instance.getLayer(id)
            ? instance.queryRenderedFeatures({ layers: [id] }).length
            : 0;
          renderedCounts[id] = count;
          totalRendered += count;
        }
        const canvas = instance.getCanvas();
        console.info('[SpatialCanvas:Diagnostics]', {
          reason,
          sources,
          layers: layerInfo,
          renderedCounts,
          totalRendered,
          center: instance.getCenter(),
          zoom: instance.getZoom(),
          pitch: instance.getPitch(),
          bounds: instance.getBounds().toArray(),
          canvas: { width: canvas.width, height: canvas.height },
          container: {
            width: container.clientWidth,
            height: container.clientHeight,
          },
        });
      };

      const checkAndEmit = () => {
        if (diagnosticsEmitted || controller.signal.aborted) {
          cleanupDiag();
          return;
        }
        const allVectorsLoaded = VECTOR_SOURCES.every(
          (id) => Boolean(instance.getSource(id)) && instance.isSourceLoaded(id)
        );
        if (allVectorsLoaded) {
          emitDiagnostics('sources-loaded');
        }
      };

      controller.signal.addEventListener('abort', cleanupDiag, { once: true });

      const markLoaderDone = () => {
        pendingLoaders -= 1;
        if (
          pendingLoaders !== 0 ||
          diagnosticsEmitted ||
          !import.meta.env.DEV ||
          controller.signal.aborted
        ) {
          return;
        }
        instance.on('render', checkAndEmit);
        instance.on('sourcedata', checkAndEmit);
        fallbackTimer = window.setTimeout(() => {
          emitDiagnostics('timeout-fallback');
        }, 3000);
        checkAndEmit();
        instance.triggerRepaint();
      };

      // 1. Satellite (optional raster background, inserted below first vector layer if present)
      void (async () => {
        try {
          const satRes = await fetchSatelliteMetadata(
            SPATIAL_ASSET_PATHS.satelliteMetadata,
            controller.signal
          );
          if (controller.signal.aborted) return;
          if (satRes.status !== 'loaded') {
            onLayerUpdateRef.current('satellite', {
              status: satRes.status,
              error: satRes.error,
            });
            return;
          }
          try {
            instance.addSource('satellite', {
              type: 'image',
              url: satRes.imageUrl,
              coordinates: satRes.metadata.coordinates,
            });
            instance.addLayer(
              {
                id: 'satellite-layer',
                type: 'raster',
                source: 'satellite',
                layout: { visibility: getVisibility('satellite') },
                paint: { 'raster-opacity': 0.55 },
              },
              getBeforeId('satellite-layer')
            );
            onLayerUpdateRef.current('satellite', {
              status: 'loaded',
              attribution: satRes.metadata.attribution,
            });
          } catch {
            rollbackLayer('satellite', ['satellite-layer']);
            onLayerUpdateRef.current('satellite', {
              status: 'invalid',
              error: 'Failed to add satellite raster source.',
            });
          }
        } finally {
          markLoaderDone();
        }
      })();

      // 2. Roads (subdued contextual line layer)
      void (async () => {
        try {
          const roadsRes = await fetchGeoJsonLayer(
            SPATIAL_ASSET_PATHS.roads,
            controller.signal
          );
          if (controller.signal.aborted) return;
          if (roadsRes.status !== 'loaded') {
            onLayerUpdateRef.current('roads', {
              status: roadsRes.status,
              error: roadsRes.error,
            });
            return;
          }
          try {
            instance.addSource('roads', { type: 'geojson', data: roadsRes.data });
            instance.addLayer(
              {
                id: 'roads-line',
                type: 'line',
                source: 'roads',
                layout: { visibility: getVisibility('roads') },
                paint: {
                  'line-color': '#CBD5CE',
                  'line-width': ['interpolate', ['linear'], ['zoom'], 14, 1.5, 17, 3],
                  'line-opacity': 0.85,
                },
              },
              getBeforeId('roads-line')
            );
            onLayerUpdateRef.current('roads', {
              status: 'loaded',
              featureCount: roadsRes.data.features.length,
            });
          } catch {
            rollbackLayer('roads', ['roads-line']);
            onLayerUpdateRef.current('roads', {
              status: 'invalid',
              error: 'Failed to add roads layer.',
            });
          }
        } finally {
          markLoaderDone();
        }
      })();

      // 3. Computational blocks
      void (async () => {
        try {
          const blocksRes = await fetchGeoJsonLayer(
            SPATIAL_ASSET_PATHS.blocks,
            controller.signal
          );
          if (controller.signal.aborted) return;
          if (blocksRes.status !== 'loaded') {
            onLayerUpdateRef.current('blocks', {
              status: blocksRes.status,
              error: blocksRes.error,
            });
            return;
          }
          try {
            const vis = getVisibility('blocks');
            instance.addSource('blocks', { type: 'geojson', data: blocksRes.data });
            instance.addLayer(
              {
                id: 'blocks-fill',
                type: 'fill',
                source: 'blocks',
                layout: { visibility: vis },
                paint: {
                  'fill-color': '#5B8A68',
                  'fill-opacity': 0.24,
                },
              },
              getBeforeId('blocks-fill')
            );
            instance.addLayer(
              {
                id: 'blocks-outline',
                type: 'line',
                source: 'blocks',
                layout: { visibility: vis },
                paint: {
                  'line-color': '#D9E5DC',
                  'line-width': 2,
                  'line-opacity': 0.9,
                },
              },
              getBeforeId('blocks-outline')
            );
            instance.addLayer(
              {
                id: 'blocks-selected',
                type: 'line',
                source: 'blocks',
                layout: { visibility: vis },
                filter: ['==', ['get', 'block_id'], ''],
                paint: {
                  'line-color': '#D3A46D',
                  'line-width': 3,
                },
              },
              getBeforeId('blocks-selected')
            );
            onLayerUpdateRef.current('blocks', {
              status: 'loaded',
              featureCount: blocksRes.data.features.length,
            });
          } catch {
            rollbackLayer('blocks', [
              'blocks-selected',
              'blocks-outline',
              'blocks-fill',
            ]);
            onLayerUpdateRef.current('blocks', {
              status: 'invalid',
              error: 'Failed to add blocks layer.',
            });
          }
        } finally {
          markLoaderDone();
        }
      })();

      // 4. Building footprints (ground-level polygons, confidence-shaded)
      void (async () => {
        try {
          const buildingsRes = await fetchGeoJsonLayer(
            SPATIAL_ASSET_PATHS.buildings,
            controller.signal
          );
          if (controller.signal.aborted) return;
          if (buildingsRes.status !== 'loaded') {
            onLayerUpdateRef.current('buildings', {
              status: buildingsRes.status,
              error: buildingsRes.error,
            });
            return;
          }
          try {
            const vis = getVisibility('buildings');
            const { flat, extrudable } = partitionBuildingFeatures(buildingsRes.data);
            instance.addSource('buildings', {
              type: 'geojson',
              data: flat,
            });
            instance.addLayer(
              {
                id: 'buildings-fill',
                type: 'fill',
                source: 'buildings',
                layout: { visibility: vis },
                paint: {
                  'fill-color': '#A8C686',
                  'fill-opacity': [
                    'interpolate',
                    ['linear'],
                    ['coalesce', ['get', 'confidence'], 0.7],
                    0.5,
                    0.5,
                    0.95,
                    0.85,
                  ],
                  'fill-outline-color': '#2E3D35',
                },
              },
              getBeforeId('buildings-fill')
            );
            instance.addLayer(
              {
                id: 'buildings-selected',
                type: 'line',
                source: 'buildings',
                layout: { visibility: vis },
                filter: ['==', ['get', 'building_id'], ''],
                paint: {
                  'line-color': '#B9685D',
                  'line-width': 2.5,
                },
              },
              getBeforeId('buildings-selected')
            );
            if (extrudable.features.length > 0) {
              instance.addSource('buildings-extrusion', {
                type: 'geojson',
                data: extrudable,
              });
              instance.addLayer(
                {
                  id: 'buildings-extrusion',
                  type: 'fill-extrusion',
                  source: 'buildings-extrusion',
                  minzoom: 14,
                  layout: { visibility: vis },
                  paint: {
                    'fill-extrusion-color': '#A8C686',
                    'fill-extrusion-height': ['get', '_validated_height_m'],
                    'fill-extrusion-base': ['get', '_validated_base_height_m'],
                    'fill-extrusion-opacity': 0.85,
                  },
                },
                getBeforeId('buildings-extrusion')
              );
              instance.addLayer(
                {
                  id: 'buildings-extrusion-selected',
                  type: 'fill-extrusion',
                  source: 'buildings-extrusion',
                  minzoom: 14,
                  layout: { visibility: vis },
                  filter: ['==', ['get', 'building_id'], ''],
                  paint: {
                    'fill-extrusion-color': '#B9685D',
                    'fill-extrusion-height': ['get', '_validated_height_m'],
                    'fill-extrusion-base': ['get', '_validated_base_height_m'],
                    'fill-extrusion-opacity': 0.95,
                  },
                },
                getBeforeId('buildings-extrusion-selected')
              );
            }
            onLayerUpdateRef.current('buildings', {
              status: 'loaded',
              featureCount: buildingsRes.data.features.length,
              heightCount: extrudable.features.length,
            });
          } catch {
            rollbackLayer('buildings-extrusion', [
              'buildings-extrusion-selected',
              'buildings-extrusion',
            ]);
            rollbackLayer('buildings', ['buildings-selected', 'buildings-fill']);
            onLayerUpdateRef.current('buildings', {
              status: 'invalid',
              error: 'Failed to add buildings layer.',
            });
          }
        } finally {
          markLoaderDone();
        }
      })();

      // 5. Provisional study boundary
      void (async () => {
        try {
          const boundaryRes = await fetchGeoJsonLayer(
            SPATIAL_ASSET_PATHS.boundary,
            controller.signal
          );
          if (controller.signal.aborted) return;
          if (boundaryRes.status !== 'loaded') {
            onLayerUpdateRef.current('boundary', {
              status: boundaryRes.status,
              error: boundaryRes.error,
            });
            return;
          }
          try {
            instance.addSource('boundary', {
              type: 'geojson',
              data: boundaryRes.data,
            });
            instance.addLayer(
              {
                id: 'boundary-outline',
                type: 'line',
                source: 'boundary',
                layout: { visibility: getVisibility('boundary') },
                paint: {
                  'line-color': '#E8B878',
                  'line-width': 2.5,
                  'line-dasharray': [4, 3],
                },
              },
              getBeforeId('boundary-outline')
            );
            const bounds = computeGeoJsonBounds(boundaryRes.data);
            if (bounds) {
              boundaryBoundsRef.current = bounds;
              instance.fitBounds(bounds, {
                padding: { top: 68, bottom: 52, left: 268, right: 296 },
                duration: 0,
                maxZoom: 17,
              });
            }
            onLayerUpdateRef.current('boundary', {
              status: 'loaded',
              featureCount: boundaryRes.data.features.length,
            });
          } catch {
            rollbackLayer('boundary', ['boundary-outline']);
            onLayerUpdateRef.current('boundary', {
              status: 'invalid',
              error: 'Failed to add boundary layer.',
            });
          }
        } finally {
          markLoaderDone();
        }
      })();
    });

    instance.on('click', (e) => {
      const queryLayers = [
        'proposed-massing-extrusion',
        'buildings-extrusion',
        'buildings-fill',
        'blocks-fill',
      ].filter((id) => Boolean(instance.getLayer(id)));
      if (!queryLayers.length) return;

      const hits = instance.queryRenderedFeatures(e.point, {
        layers: queryLayers,
      });
      if (!hits.length) {
        onSelectRef.current(null, []);
        return;
      }

      const seen = new Set<string>();
      const candidates: SelectedFeature[] = [];
      for (let idx = 0; idx < hits.length; idx++) {
        const f = hits[idx];
        const layerId: SelectedFeature['layerId'] =
          f.layer.id === 'blocks-fill'
            ? 'blocks'
            : f.layer.id === 'proposed-massing-extrusion'
              ? 'proposed-massing'
              : 'buildings';
        const props = (f.properties ?? {}) as Record<string, unknown>;
        const { id, dedupeKey } = resolveStableFeatureId(
          layerId,
          props,
          f.id,
          idx
        );
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        candidates.push({ layerId, id, properties: props });
      }

      const order: Record<SelectedFeature['layerId'], number> = {
        'proposed-massing': 0,
        buildings: 1,
        blocks: 2,
      };
      candidates.sort((a, b) => {
        if (a.layerId !== b.layerId) {
          return order[a.layerId] - order[b.layerId];
        }
        return a.id.localeCompare(b.id);
      });

      onSelectRef.current(candidates[0], candidates);
    });

    return () => {
      controller.abort();
      resizeObserver.disconnect();
      instance.remove();
      mapRef.current = null;
    };
  }, []);

  // Theme-aware background without recreating map
  useEffect(() => {
    const instance = mapRef.current;
    if (!instance || !instance.getLayer('bg')) return;
    instance.setPaintProperty('bg', 'background-color', BG_BY_THEME[theme]);
  }, [theme]);

  // Camera preset updates
  useEffect(() => {
    const instance = mapRef.current;
    if (!instance) return;
    if (cameraPreset === 'perspective') {
      instance.easeTo({ pitch: 48, bearing: -20, duration: 500 });
    } else {
      instance.easeTo({ pitch: 0, bearing: 0, duration: 500 });
    }
  }, [cameraPreset]);

  // Reset camera
  useEffect(() => {
    if (resetSignal === 0) return;
    const instance = mapRef.current;
    if (!instance) return;
    if (boundaryBoundsRef.current) {
      instance.fitBounds(boundaryBoundsRef.current, {
        padding: { top: 68, bottom: 52, left: 268, right: 296 },
        pitch: 0,
        bearing: 0,
        duration: 500,
        maxZoom: 17,
      });
    } else {
      instance.easeTo({
        center: DHARAVI_CENTER,
        zoom: DHARAVI_DEFAULT_ZOOM,
        pitch: 0,
        bearing: 0,
        duration: 500,
      });
    }
  }, [resetSignal]);

  // Layer visibility toggles
  useEffect(() => {
    const instance = mapRef.current;
    if (!instance) return;
    for (const layer of layers) {
      if (layer.status !== 'loaded') continue;
      const vis = layer.visible ? 'visible' : 'none';
      for (const mapLayerId of LAYER_MAP_IDS[layer.id]) {
        if (instance.getLayer(mapLayerId)) {
          instance.setLayoutProperty(mapLayerId, 'visibility', vis);
        }
      }
    }
  }, [layers]);

  // Proposed redevelopment massing (scenario-derived, separate source & layers)
  useEffect(() => {
    const instance = mapRef.current;
    if (!instance) return;

    const cleanupProposed = () => {
      for (const lid of LAYER_MAP_IDS['proposed-massing']) {
        if (instance.getLayer(lid)) instance.removeLayer(lid);
      }
      if (instance.getSource('proposed-massing')) {
        instance.removeSource('proposed-massing');
      }
    };

    let cancelled = false;

    const applyProposed = () => {
      if (cancelled) return;
      if (proposedMassing === undefined || proposedMassing === null) {
        cleanupProposed();
        onLayerUpdateRef.current('proposed-massing', {
          status: 'unavailable',
          featureCount: undefined,
          error: 'No scenario massing data supplied.',
        });
        return;
      }

      const res = validateProposedMassingCollection(proposedMassing);
      if (res.status !== 'loaded') {
        cleanupProposed();
        onLayerUpdateRef.current('proposed-massing', {
          status: res.status,
          featureCount: undefined,
          error: res.error,
        });
        return;
      }

      try {
        cleanupProposed();
        const found = layersRef.current.find((l) => l.id === 'proposed-massing');
        const vis = found?.visible === false ? 'none' : 'visible';
        instance.addSource('proposed-massing', {
          type: 'geojson',
          data: res.data,
        });
        const beforeId = instance.getLayer('boundary-outline')
          ? 'boundary-outline'
          : undefined;
        instance.addLayer(
          {
            id: 'proposed-massing-extrusion',
            type: 'fill-extrusion',
            source: 'proposed-massing',
            layout: { visibility: vis },
            paint: {
              'fill-extrusion-color': '#D3A46D',
              'fill-extrusion-height': ['get', '_validated_height_m'],
              'fill-extrusion-base': ['get', '_validated_base_height_m'],
              'fill-extrusion-opacity': 0.82,
            },
          },
          beforeId
        );
        instance.addLayer(
          {
            id: 'proposed-massing-selected',
            type: 'fill-extrusion',
            source: 'proposed-massing',
            layout: { visibility: vis },
            filter: ['==', ['get', 'massing_id'], ''],
            paint: {
              'fill-extrusion-color': '#B9685D',
              'fill-extrusion-height': ['get', '_validated_height_m'],
              'fill-extrusion-base': ['get', '_validated_base_height_m'],
              'fill-extrusion-opacity': 0.95,
            },
          },
          beforeId
        );
        onLayerUpdateRef.current('proposed-massing', {
          status: 'loaded',
          featureCount: res.data.features.length,
          error: undefined,
        });
      } catch {
        cleanupProposed();
        onLayerUpdateRef.current('proposed-massing', {
          status: 'invalid',
          error: 'Failed to add proposed massing layer.',
        });
      }
    };

    const onLoad = () => {
      if (!cancelled) applyProposed();
    };

    if (instance.isStyleLoaded()) {
      applyProposed();
    } else {
      instance.on('load', onLoad);
    }

    return () => {
      cancelled = true;
      instance.off('load', onLoad);
    };
  }, [proposedMassing]);

  // Selection highlight
  useEffect(() => {
    const instance = mapRef.current;
    if (!instance) return;
    if (instance.getLayer('blocks-selected')) {
      instance.setFilter(
        'blocks-selected',
        buildSelectionHighlightFilter('blocks', selected) as maplibregl.FilterSpecification
      );
    }
    if (instance.getLayer('buildings-selected')) {
      instance.setFilter(
        'buildings-selected',
        buildSelectionHighlightFilter('buildings', selected) as maplibregl.FilterSpecification
      );
    }
    if (instance.getLayer('buildings-extrusion-selected')) {
      instance.setFilter(
        'buildings-extrusion-selected',
        buildSelectionHighlightFilter('buildings', selected) as maplibregl.FilterSpecification
      );
    }
    if (instance.getLayer('proposed-massing-selected')) {
      instance.setFilter(
        'proposed-massing-selected',
        buildSelectionHighlightFilter('proposed-massing', selected) as maplibregl.FilterSpecification
      );
    }
  }, [selected]);

  return <div ref={containerRef} className="spatial-canvas" />;
}
