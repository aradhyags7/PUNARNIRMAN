import { useEffect, useRef } from 'react';
import * as maplibregl from 'maplibre-gl';
import type { Map as MapInstance } from 'maplibre-gl';
import type { Theme } from '../../hooks/useTheme';
import {
  DHARAVI_CENTER,
  DHARAVI_DEFAULT_ZOOM,
  SPATIAL_ASSET_PATHS,
  fetchGeoJsonLayer,
  fetchSatelliteMetadata,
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
  buildings: ['buildings-fill', 'buildings-selected'],
};

export function SpatialCanvas({
  theme,
  cameraPreset,
  resetSignal,
  layers,
  selected,
  onLayerUpdate,
  onSelectFeatures,
  onViewportChange,
}: SpatialCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapInstance | null>(null);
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
      pitch: 0,
      bearing: 0,
      style: {
        version: 8,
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
      new maplibregl.NavigationControl({ showCompass: true }),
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

      // 1. Satellite (optional raster background, inserted below first vector layer if present)
      void (async () => {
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
          const beforeId = [
            'roads-line',
            'blocks-fill',
            'buildings-fill',
            'boundary-outline',
          ].find((id) => Boolean(instance.getLayer(id)));
          instance.addLayer(
            {
              id: 'satellite-layer',
              type: 'raster',
              source: 'satellite',
              layout: { visibility: getVisibility('satellite') },
              paint: { 'raster-opacity': 0.85 },
            },
            beforeId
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
      })();

      // 2. Roads (subdued contextual line layer)
      void (async () => {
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
          instance.addLayer({
            id: 'roads-line',
            type: 'line',
            source: 'roads',
            layout: { visibility: getVisibility('roads') },
            paint: {
              'line-color': '#8b9890',
              'line-width': 1.2,
              'line-opacity': 0.55,
            },
          });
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
      })();

      // 3. Computational blocks
      void (async () => {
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
          instance.addLayer({
            id: 'blocks-fill',
            type: 'fill',
            source: 'blocks',
            layout: { visibility: vis },
            paint: {
              'fill-color': '#76977C',
              'fill-opacity': 0.18,
            },
          });
          instance.addLayer({
            id: 'blocks-outline',
            type: 'line',
            source: 'blocks',
            layout: { visibility: vis },
            paint: {
              'line-color': '#263A32',
              'line-width': 1.5,
            },
          });
          instance.addLayer({
            id: 'blocks-selected',
            type: 'line',
            source: 'blocks',
            layout: { visibility: vis },
            filter: ['==', ['get', 'block_id'], ''],
            paint: {
              'line-color': '#D3A46D',
              'line-width': 3,
            },
          });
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
      })();

      // 4. Building footprints (ground-level polygons, confidence-shaded)
      void (async () => {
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
          instance.addSource('buildings', {
            type: 'geojson',
            data: buildingsRes.data,
          });
          instance.addLayer({
            id: 'buildings-fill',
            type: 'fill',
            source: 'buildings',
            layout: { visibility: vis },
            paint: {
              'fill-color': '#9fb78e',
              'fill-opacity': [
                'interpolate',
                ['linear'],
                ['coalesce', ['get', 'confidence'], 0.7],
                0.5,
                0.3,
                0.95,
                0.75,
              ],
              'fill-outline-color': '#4A5A52',
            },
          });
          instance.addLayer({
            id: 'buildings-selected',
            type: 'line',
            source: 'buildings',
            layout: { visibility: vis },
            filter: ['==', ['get', 'building_id'], ''],
            paint: {
              'line-color': '#B9685D',
              'line-width': 2.5,
            },
          });
          onLayerUpdateRef.current('buildings', {
            status: 'loaded',
            featureCount: buildingsRes.data.features.length,
          });
        } catch {
          rollbackLayer('buildings', ['buildings-selected', 'buildings-fill']);
          onLayerUpdateRef.current('buildings', {
            status: 'invalid',
            error: 'Failed to add buildings layer.',
          });
        }
      })();

      // 5. Provisional study boundary
      void (async () => {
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
          instance.addLayer({
            id: 'boundary-outline',
            type: 'line',
            source: 'boundary',
            layout: { visibility: getVisibility('boundary') },
            paint: {
              'line-color': '#D3A46D',
              'line-width': 2,
              'line-dasharray': [4, 3],
            },
          });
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
      })();
    });

    instance.on('click', (e) => {
      const queryLayers = ['buildings-fill', 'blocks-fill'].filter((id) =>
        Boolean(instance.getLayer(id))
      );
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
      for (const f of hits) {
        const isBlock = f.layer.id === 'blocks-fill';
        const layerId: 'blocks' | 'buildings' = isBlock ? 'blocks' : 'buildings';
        const props = (f.properties ?? {}) as Record<string, unknown>;
        const rawId = isBlock ? props.block_id : props.building_id;
        const id = rawId ? String(rawId) : String(f.id ?? 'unknown');
        const key = `${layerId}:${id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        candidates.push({ layerId, id, properties: props });
      }

      candidates.sort((a, b) => {
        if (a.layerId !== b.layerId) {
          return a.layerId === 'buildings' ? -1 : 1;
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
    instance.easeTo({
      center: DHARAVI_CENTER,
      zoom: DHARAVI_DEFAULT_ZOOM,
      pitch: 0,
      bearing: 0,
      duration: 500,
    });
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

  // Selection highlight
  useEffect(() => {
    const instance = mapRef.current;
    if (!instance) return;
    if (instance.getLayer('blocks-selected')) {
      instance.setFilter('blocks-selected', [
        '==',
        ['get', 'block_id'],
        selected?.layerId === 'blocks' ? selected.id : '',
      ]);
    }
    if (instance.getLayer('buildings-selected')) {
      instance.setFilter('buildings-selected', [
        '==',
        ['get', 'building_id'],
        selected?.layerId === 'buildings' ? selected.id : '',
      ]);
    }
  }, [selected]);

  return <div ref={containerRef} className="spatial-canvas" />;
}
