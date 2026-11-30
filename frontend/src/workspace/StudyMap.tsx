import { useEffect, useRef, useState } from 'react';
import { Map as MapLibreMap, NavigationControl, ScaleControl, setWorkerUrl, type Map as MapInstance } from 'maplibre-gl';
import mapWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import type { FeatureCollection } from 'geojson';
import {
  computeGeoJsonBounds, DHARAVI_CENTER, fetchGeoJsonLayer, fetchSatelliteMetadata,
  SPATIAL_ASSET_PATHS, type GeoJsonResult,
} from '../components/spatial/spatialData';
import type { Phase, Selection } from './model';
import { resolveImageryProvider } from './imageryProviders';
import { addTwinLayers, drawTwin, enrichFootprints, setTwinGeometry, twinLayerIds, type SceneFrame } from './TwinLayers';
import { loadTwinCatalog, sceneModes, type SceneMode, type SceneView, type TwinPlan } from './twinModel';
import { profileEnabled, startSceneProfile } from './sceneProfile';

setWorkerUrl(mapWorkerUrl);

export const layerLabels = {
  buildings: 'Building footprints',
  context: 'Surrounding context',
  blocks: 'Redevelopment blocks',
  roads: 'Roads & railways',
  approved: 'Scenario-eligible areas',
  restricted: 'Restricted / unknown land',
  existing: 'Existing blocks',
  active: 'Active construction',
  complete: 'Completed rehabilitation',
  facilities: 'Essential facilities',
};
export type Layer = keyof typeof layerLabels;
export type Layers = Record<Layer, boolean>;
export const defaultLayers: Layers = {
  buildings: true,
  context: true,
  blocks: true,
  roads: true,
  approved: true,
  restricted: false,
  existing: true,
  active: true,
  complete: true,
  facilities: false,
};
export type StudyData = Awaited<ReturnType<typeof loadStudy>>;

export async function loadStudy(signal: AbortSignal) {
  const [boundary, blocks, buildings, roads, contextBuildings, contextRoads, contextRailways, satellite, twin] = await Promise.all([
    fetchGeoJsonLayer(SPATIAL_ASSET_PATHS.boundary, signal),
    fetchGeoJsonLayer(SPATIAL_ASSET_PATHS.blocks, signal),
    fetchGeoJsonLayer(SPATIAL_ASSET_PATHS.buildings, signal),
    fetchGeoJsonLayer(SPATIAL_ASSET_PATHS.roads, signal),
    fetchGeoJsonLayer(SPATIAL_ASSET_PATHS.contextBuildings, signal),
    fetchGeoJsonLayer(SPATIAL_ASSET_PATHS.contextRoads, signal),
    fetchGeoJsonLayer(SPATIAL_ASSET_PATHS.contextRailways, signal),
    fetchSatelliteMetadata(SPATIAL_ASSET_PATHS.satelliteMetadata, signal),
    loadTwinCatalog(signal),
  ]);
  return { boundary, blocks, buildings, roads, contextBuildings, contextRoads, contextRailways, satellite, twin };
}

const phaseColors: Record<Phase, string> = { existing: '#c4bbac', active: '#c88a38', complete: '#64a797' };
const heightView = { pitch: 48, bearing: -14 };
const streetView = { pitch: 58, bearing: -24 };
const phaseLayers = ['existing', 'active', 'complete'] as const;
const visibilityLayers: Record<Layer, string[]> = {
  buildings: ['footprints', 'selected-building'],
  context: ['context-volumes'],
  blocks: ['block-fill', 'block-line', 'selected-block'],
  roads: ['context-road-casing', 'context-road-lines', 'road-lines', 'railway-bed', 'railway-ties'],
  approved: ['model-area'],
  restricted: ['restricted-area'],
  existing: ['phase-existing'],
  active: ['phase-active'],
  complete: ['phase-complete'],
  facilities: [],
};

interface Props {
  study: StudyData | null;
  mode: SceneMode;
  view: SceneView;
  twinPlan: TwinPlan;
  planReady: boolean;
  period: number;
  lastPeriod: number;
  speed: number;
  layers: Layers;
  phases: ReadonlyMap<string, Phase>;
  modelled: ReadonlySet<string>;
  selected: Selection | null;
  splitCompare?: boolean;
  onSplitCompare?: (active: boolean) => void;
  onSelect: (selection: Selection | null) => void;
  onMode: (mode: SceneMode) => void;
  onView: (view: SceneView) => void;
}

function addVector(map: MapInstance, source: string, result: GeoJsonResult, promoteId?: string) {
  if (result.status === 'loaded') map.addSource(source, { type: 'geojson', data: result.data as FeatureCollection, promoteId });
}

function addStudyLayers(map: MapInstance, study: StudyData) {
  const bundledSat = study.satellite.status === 'loaded' ? study.satellite : null;
  const imagery = resolveImageryProvider(bundledSat);
  if (imagery?.tileUrl) {
    map.addSource('satellite', {
      type: 'raster',
      tiles: [imagery.tileUrl],
      tileSize: 256,
      maxzoom: imagery.maxZoom,
      attribution: imagery.attribution,
    });
    map.addLayer({ id: 'imagery', type: 'raster', source: 'satellite', paint: { 'raster-resampling': 'linear' } });
  } else if (imagery?.imageUrl && imagery.coordinates) {
    map.addSource('satellite', {
      type: 'image',
      url: imagery.imageUrl,
      coordinates: imagery.coordinates,
    });
    map.addLayer({ id: 'imagery', type: 'raster', source: 'satellite', paint: { 'raster-resampling': 'linear' } });
  }

  addVector(map, 'context-buildings', study.contextBuildings, 'context_id');
  addVector(map, 'context-roads', study.contextRoads);
  addVector(map, 'context-railways', study.contextRailways);
  addVector(map, 'boundary', study.boundary);
  addVector(map, 'blocks', study.blocks, 'block_id');
  const existing = study.buildings.status === 'loaded'
    ? { status: 'loaded' as const, data: enrichFootprints(study.buildings.data, study.twin) }
    : study.buildings;
  addVector(map, 'buildings', existing, 'building_id');
  addVector(map, 'roads', study.roads);

  if (map.getSource('context-roads')) {
    map.addLayer({
      id: 'context-road-casing',
      type: 'line',
      source: 'context-roads',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#cfc8ba',
        'line-width': [
          'interpolate', ['linear'], ['zoom'],
          12, ['match', ['get', 'highway'], ['primary', 'trunk'], 3, ['secondary', 'tertiary'], 2, 0.8],
          18, ['match', ['get', 'highway'], ['primary', 'trunk'], 12, ['secondary', 'tertiary'], 8.5, 4.2],
        ],
        'line-opacity': 0.9,
      },
    });
    map.addLayer({
      id: 'context-road-lines',
      type: 'line',
      source: 'context-roads',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#fbfaf6',
        'line-width': [
          'interpolate', ['linear'], ['zoom'],
          12, ['match', ['get', 'highway'], ['primary', 'trunk'], 1.8, ['secondary', 'tertiary'], 1.1, 0.4],
          18, ['match', ['get', 'highway'], ['primary', 'trunk'], 9.2, ['secondary', 'tertiary'], 6.2, 2.8],
        ],
        'line-opacity': 0.96,
      },
    });
  }

  if (map.getSource('context-railways')) {
    map.addLayer({
      id: 'railway-bed',
      type: 'line',
      source: 'context-railways',
      paint: {
        'line-color': '#67717b',
        'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1.4, 18, 4.6],
        'line-opacity': 0.85,
      },
    });
    map.addLayer({
      id: 'railway-ties',
      type: 'line',
      source: 'context-railways',
      paint: {
        'line-color': '#eef1f4',
        'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.8, 18, 2.2],
        'line-dasharray': [2, 2],
        'line-opacity': 0.85,
      },
    });
  }

  if (map.getSource('boundary')) {
    map.addLayer({
      id: 'study-fill',
      type: 'fill',
      source: 'boundary',
      paint: { 'fill-color': '#c7c1b3', 'fill-opacity': 0.24 },
    });
  }
  if (map.getSource('blocks')) {
    map.addLayer({
      id: 'block-fill',
      type: 'fill',
      source: 'blocks',
      paint: { 'fill-color': '#426e77', 'fill-opacity': 0.05 },
    });
    map.addLayer({
      id: 'restricted-area',
      type: 'line',
      source: 'blocks',
      filter: ['in', ['get', 'land_status'], ['literal', ['restricted', 'unknown']]],
      paint: { 'line-color': '#a8584b', 'line-width': 1.8, 'line-dasharray': [2, 1] },
    });
    map.addLayer({
      id: 'model-area',
      type: 'fill',
      source: 'blocks',
      paint: {
        'fill-color': '#74bca2',
        'fill-opacity': ['case', ['boolean', ['feature-state', 'modelled'], false], 0.11, 0],
      },
    });
    for (const phase of phaseLayers) {
      map.addLayer({
        id: `phase-${phase}`,
        type: 'fill',
        source: 'blocks',
        paint: {
          'fill-color': phaseColors[phase],
          'fill-opacity': ['case', ['==', ['feature-state', 'phase'], phase], phase === 'existing' ? 0.04 : 0.28, 0],
          'fill-opacity-transition': { duration: 180 },
        },
      });
    }
  }
  if (map.getSource('buildings')) {
    map.addLayer({
      id: 'footprints',
      type: 'fill',
      source: 'buildings',
      paint: { 'fill-color': '#edf1ed', 'fill-outline-color': '#343f43', 'fill-opacity': 0.35 },
    });
  }
  if (map.getSource('roads')) {
    map.addLayer({
      id: 'road-lines',
      type: 'line',
      source: 'roads',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#f5f0e2',
        'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.7, 18, 3.2],
        'line-opacity': 0.94,
      },
    });
  }
  if (map.getSource('blocks')) {
    map.addLayer({
      id: 'block-line',
      type: 'line',
      source: 'blocks',
      paint: { 'line-color': '#f3f7ee', 'line-width': 1.25, 'line-opacity': 0.84 },
    });
  }
  if (map.getSource('boundary')) {
    map.addLayer({
      id: 'study-outline',
      type: 'line',
      source: 'boundary',
      paint: { 'line-color': '#245e50', 'line-width': 2.2, 'line-dasharray': [2, 1.2] },
    });
  }
  for (const [id, source, property] of [
    ['selected-block', 'blocks', 'block_id'],
    ['selected-building', 'buildings', 'building_id'],
  ]) {
    if (map.getSource(source)) {
      map.addLayer({
        id,
        type: 'line',
        source,
        filter: ['==', ['get', property], ''],
        paint: { 'line-color': '#ffefab', 'line-width': 3.4 },
      });
    }
  }
  addTwinLayers(map);
}

function updateStyle(map: MapInstance, { mode, layers }: Props) {
  const satellite = mode === 'satellite' && !!map.getLayer('imagery');
  const update = (id: string, property: Parameters<MapInstance['setPaintProperty']>[1], value: string | number) => {
    if (map.getLayer(id)) map.setPaintProperty(id, property, value);
  };
  if (map.getLayer('imagery')) map.setLayoutProperty('imagery', 'visibility', satellite ? 'visible' : 'none');
  update('background', 'background-color', satellite ? '#cbd1c8' : '#eae7df');
  update('study-fill', 'fill-opacity', satellite ? 0.14 : 0.24);
  update('footprints', 'fill-color', satellite ? '#e7e9dd' : '#b7afa0');
  update('footprints', 'fill-outline-color', satellite ? '#444943' : '#ad9f8c');
  update('footprints', 'fill-opacity', satellite ? 0.18 : 0.28);
  update('context-road-casing', 'line-color', satellite ? '#555b58' : '#d2cbbd');
  update('context-road-lines', 'line-color', satellite ? '#eae1c9' : '#fcfbf8');
  update('context-road-lines', 'line-opacity', satellite ? 0.82 : 0.96);
  update('road-lines', 'line-color', satellite ? '#eee4c8' : '#fbf9f2');
  update('block-line', 'line-color', satellite ? '#f3f7ee' : '#858875');
  update('study-outline', 'line-color', satellite ? '#def7e8' : '#245e50');

  for (const id of Object.keys(visibilityLayers) as Layer[]) {
    for (const layer of visibilityLayers[id]) {
      if (map.getLayer(layer)) map.setLayoutProperty(layer, 'visibility', layers[id] ? 'visible' : 'none');
    }
  }
}

function updateBlockStates(map: MapInstance, { study, phases, modelled, selected }: Props) {
  if (map.getSource('blocks') && study?.blocks.status === 'loaded') {
    for (const feature of study.blocks.data.features) {
      const id = feature.properties?.block_id;
      if (typeof id !== 'string') continue;
      map.setFeatureState({ source: 'blocks', id }, { phase: phases.get(id) ?? '', modelled: modelled.has(id) });
    }
    map.setFilter('selected-block', ['==', ['get', 'block_id'], selected?.kind === 'block' ? selected.id : selected?.blockId ?? '']);
  }
  if (map.getLayer('selected-building')) {
    map.setFilter('selected-building', ['==', ['get', 'building_id'], selected?.kind === 'building' ? selected.id : '']);
  }
}

function cameraMode(mode: SceneMode, threeD: boolean) {
  if (!threeD) return { pitch: 0, bearing: 0 };
  return mode === 'satellite' ? { pitch: 44, bearing: -10 } : heightView;
}

function motionTime(duration: number) {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : duration;
}

function computeFinalPhases(twinPlan: TwinPlan, scenarioPhases: ReadonlyMap<string, Phase>) {
  const finalMap = new Map<string, Phase>(scenarioPhases);
  for (const b of twinPlan.byBuilding.values()) {
    finalMap.set(b.geometry_id, 'complete');
  }
  return finalMap;
}

export function StudyMap(props: Props) {
  const stageRef = useRef<HTMLElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const afterContainer = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapInstance | null>(null);
  const afterMapRef = useRef<MapInstance | null>(null);
  const latest = useRef(props);
  latest.current = props;

  const [error, setError] = useState('');
  const [sourceError, setSourceError] = useState(false);
  const [contextLost, setContextLost] = useState(false);
  const [ready, setReady] = useState(false);
  const [threeD, setThreeD] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [splitPos, setSplitPos] = useState(50);

  const bounds = useRef<[[number, number], [number, number]] | null>(null);
  const profileOutput = useRef<HTMLOutputElement>(null);
  const profile = useRef<ReturnType<typeof startSceneProfile>>();
  const fitted = useRef(true);
  const lastFrame = useRef<SceneFrame | null>(null);

  const bundledSat = props.study?.satellite.status === 'loaded' ? props.study.satellite : null;
  const imagery = resolveImageryProvider(bundledSat);
  const date = bundledSat?.metadata.acquisition_datetime ? new Date(bundledSat.metadata.acquisition_datetime) : null;
  const acquisition = date && !Number.isNaN(date.valueOf())
    ? new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'UTC' }).format(date)
    : '';

  function fit(duration: number, reset = false) {
    if (bounds.current && mapRef.current) {
      const map = mapRef.current;
      fitted.current = true;
      const orientation = reset ? cameraMode(latest.current.mode, threeD) : { pitch: map.getPitch(), bearing: map.getBearing() };
      const camera = map.cameraForBounds(bounds.current, {
        ...orientation,
        padding: { top: 54, bottom: 50, left: 36, right: 36 },
        maxZoom: 17.5,
      });
      if (camera?.zoom !== undefined) {
        const oblique = orientation.pitch > 10 && map.getContainer().clientWidth > 540;
        map.easeTo({
          ...camera,
          ...orientation,
          zoom: camera.zoom + (oblique ? 0.56 : 0),
          offset: oblique ? [12, -20] : [0, 0],
          duration: motionTime(duration),
        });
      }
    }
  }

  function focusBlock() {
    const selected = latest.current.selected;
    const blocks = latest.current.study?.blocks;
    const id = selected?.kind === 'block' ? selected.id : selected?.blockId;
    const feature = id && blocks?.status === 'loaded'
      ? blocks.data.features.find((item) => item.properties?.block_id === id)
      : undefined;
    const map = mapRef.current;
    if (!feature || !map) return;
    const extent = computeGeoJsonBounds({ type: 'FeatureCollection', features: [feature] });
    if (!extent) return;
    fitted.current = false;
    map.fitBounds(extent, {
      pitch: map.getPitch(),
      bearing: map.getBearing(),
      duration: motionTime(560),
      linear: true,
      maxZoom: 18.5,
      padding: { left: 44, right: 44, top: 104, bottom: 82 },
    });
  }

  function toggleFullscreen() {
    const el = stageRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      void el.requestFullscreen?.().catch(() => {});
    } else {
      void document.exitFullscreen?.().catch(() => {});
    }
  }

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(document.fullscreenElement === stageRef.current);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    if (!container.current || !props.study) return;
    const data = props.study;
    let map: MapInstance;
    try {
      map = new MapLibreMap({
        container: container.current,
        center: DHARAVI_CENTER,
        zoom: 15.2,
        maxZoom: 20,
        minZoom: 13,
        maxPitch: 64,
        ...cameraMode(latest.current.mode, threeD),
        maxTileCacheSize: 64,
        style: {
          version: 8,
          sources: {},
          layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#eae7df' } }],
        },
      });
    } catch {
      setError('This browser could not initialize the map. WebGL is required.');
      return;
    }
    mapRef.current = map;
    if (profileOutput.current) profile.current = startSceneProfile(map, profileOutput.current);
    map.on('error', (event) => {
      console.warn('Dharavi map rendering:', event.error);
      setSourceError(true);
    });
    map.on('webglcontextlost', () => setContextLost(true));
    map.on('webglcontextrestored', () => setContextLost(false));
    map.on('movestart', (event) => { if (event.originalEvent) fitted.current = false; });
    map.addControl(new NavigationControl({ showCompass: true }), 'top-right');
    map.addControl(new ScaleControl({ unit: 'metric' }), 'bottom-left');
    const observer = new ResizeObserver(() => {
      if (!container.current?.clientHeight || !container.current.clientWidth) return;
      map.resize();
      if (fitted.current) fit(0);
    });
    observer.observe(container.current);
    map.on('load', () => {
      try {
        addStudyLayers(map, data);
        if (data.boundary.status === 'loaded') bounds.current = computeGeoJsonBounds(data.boundary.data);
        updateStyle(map, latest.current);
        updateBlockStates(map, latest.current);
        setTwinGeometry(map, latest.current.twinPlan);
        fit(0, true);
        setReady(true);
      } catch {
        setError('The published study layers could not be rendered.');
      }
    });
    map.on('click', (event) => {
      const layerIds = [...twinLayerIds, 'footprints', 'block-fill', ...phaseLayers.map((phase) => `phase-${phase}`)]
        .filter((id) => map.getLayer(id));
      const features = layerIds.length ? map.queryRenderedFeatures(event.point, { layers: layerIds }) : [];
      const proposed = features.find((f) => f.source === 'proposed')?.properties;
      const building = features.find((f) => f.source === 'buildings')?.properties;
      const blockId = features.find((f) => f.source === 'blocks')?.properties?.block_id;
      const selection: Selection | null = typeof proposed?.building_id === 'string'
        ? { kind: 'proposed', id: proposed.building_id, blockId: proposed.geometry_id }
        : typeof building?.building_id === 'string'
          ? { kind: 'building', id: building.building_id, blockId: building.block_id ?? blockId }
          : typeof blockId === 'string' ? { kind: 'block', id: blockId } : null;
      latest.current.onSelect(selection);
    });
    return () => {
      observer.disconnect();
      profile.current?.dispose();
      profile.current = undefined;
      map.remove();
      mapRef.current = null;
      lastFrame.current = null;
      setReady(false);
    };
  }, [props.study]);

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    updateStyle(map, latest.current);
  }, [props.mode, props.layers, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    map.easeTo({ ...cameraMode(props.mode, threeD), duration: motionTime(500) });
  }, [threeD, ready]);

  useEffect(() => {
    if (ready && mapRef.current) updateBlockStates(mapRef.current, latest.current);
  }, [props.phases, props.modelled, props.selected, ready]);

  useEffect(() => {
    if (ready && mapRef.current) setTwinGeometry(mapRef.current, props.twinPlan);
  }, [props.twinPlan, ready]);

  useEffect(() => {
    if (!ready || !mapRef.current?.getLayer('proposed-volumes') || contextLost) return;
    const effectivePeriod = props.splitCompare ? -1 : props.view === 'before' ? -1 : props.period;
    const effectivePhases = props.splitCompare ? new Map<string, Phase>() : props.phases;
    const frame: SceneFrame = {
      plan: props.twinPlan,
      period: effectivePeriod,
      phases: effectivePhases,
      mode: props.mode,
      selected: props.selected,
      speed: props.speed,
      showBuildings: props.layers.buildings,
      showActive: props.layers.active,
      showComplete: props.layers.complete,
      showContext: props.layers.context,
    };
    const animate = !props.splitCompare && motionTime(1) !== 0;
    const previous = lastFrame.current;
    const stop = drawTwin(mapRef.current, frame, previous, animate);
    if (!props.splitCompare && previous?.period !== frame.period && frame.period >= 0) {
      const animated = animate && !!previous && (previous.plan === frame.plan || previous.period === -1)
        && Math.abs(frame.period - previous.period) === 1;
      profile.current?.periodChange(animated, animated ? 680 / frame.speed : 0);
    }
    lastFrame.current = frame;
    return stop;
  }, [props.twinPlan, props.period, props.phases, props.view, props.mode, props.selected, props.speed, props.layers, props.splitCompare, ready, contextLost]);

  // Synchronized Before/After split-screen right-hand map (Final Proposed Masterplan)
  useEffect(() => {
    if (!props.splitCompare || !ready || !props.study || !afterContainer.current || !mapRef.current) {
      return;
    }
    const baseMap = mapRef.current;
    let afterMap: MapInstance;
    try {
      afterMap = new MapLibreMap({
        container: afterContainer.current,
        center: baseMap.getCenter(),
        zoom: baseMap.getZoom(),
        pitch: baseMap.getPitch(),
        bearing: baseMap.getBearing(),
        maxZoom: 20,
        minZoom: 13,
        maxPitch: 64,
        interactive: true,
        style: {
          version: 8,
          sources: {},
          layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#eae7df' } }],
        },
      });
    } catch {
      return;
    }
    afterMapRef.current = afterMap;
    let syncing = false;
    const syncFromTo = (src: MapInstance, dst: MapInstance) => {
      if (syncing) return;
      syncing = true;
      dst.jumpTo({
        center: src.getCenter(),
        zoom: src.getZoom(),
        pitch: src.getPitch(),
        bearing: src.getBearing(),
      });
      syncing = false;
    };
    const onBaseMove = () => syncFromTo(baseMap, afterMap);
    const onAfterMove = () => syncFromTo(afterMap, baseMap);
    baseMap.on('move', onBaseMove);
    afterMap.on('move', onAfterMove);

    afterMap.on('load', () => {
      if (!latest.current.study) return;
      addStudyLayers(afterMap, latest.current.study);
      const finalPhases = computeFinalPhases(latest.current.twinPlan, latest.current.phases);
      updateStyle(afterMap, latest.current);
      updateBlockStates(afterMap, { ...latest.current, phases: finalPhases });
      setTwinGeometry(afterMap, latest.current.twinPlan);
      drawTwin(afterMap, {
        plan: latest.current.twinPlan,
        period: latest.current.lastPeriod,
        phases: finalPhases,
        mode: latest.current.mode,
        selected: latest.current.selected,
        speed: 1,
        showBuildings: latest.current.layers.buildings,
        showActive: true,
        showComplete: true,
        showContext: latest.current.layers.context,
      }, null, false);
    });

    return () => {
      baseMap.off('move', onBaseMove);
      afterMap.off('move', onAfterMove);
      afterMap.remove();
      afterMapRef.current = null;
    };
  }, [props.splitCompare, ready, props.study]);

  useEffect(() => {
    const afterMap = afterMapRef.current;
    if (!props.splitCompare || !afterMap || !afterMap.isStyleLoaded()) return;
    const finalPhases = computeFinalPhases(props.twinPlan, props.phases);
    updateStyle(afterMap, props);
    updateBlockStates(afterMap, { ...props, phases: finalPhases });
    setTwinGeometry(afterMap, props.twinPlan);
    drawTwin(afterMap, {
      plan: props.twinPlan,
      period: props.lastPeriod,
      phases: finalPhases,
      mode: props.mode,
      selected: props.selected,
      speed: 1,
      showBuildings: props.layers.buildings,
      showActive: true,
      showComplete: true,
      showContext: props.layers.context,
    }, null, false);
  }, [props.splitCompare, props.mode, props.layers, props.twinPlan, props.lastPeriod, props.selected]);

  return (
    <section ref={stageRef} className={`map-stage${isFullscreen ? ' is-fullscreen' : ''}`} aria-label="Dharavi planning map">
      <div className="map-container" ref={container} />
      {props.splitCompare && props.planReady && (
        <div
          className="map-split-overlay"
          style={{ clipPath: `inset(0 0 0 ${splitPos}%)` }}
          aria-label="Final masterplan split comparison"
        >
          <div className="map-container" ref={afterContainer} />
        </div>
      )}
      {props.splitCompare && props.planReady && (
        <>
          <div className="split-divider" style={{ left: `${splitPos}%` }}>
            <span className="split-tag split-left">Existing</span>
            <input
              type="range"
              aria-label="Before and after split divider"
              min={10}
              max={90}
              value={splitPos}
              onChange={(e) => setSplitPos(Number(e.target.value))}
              className="split-slider"
            />
            <span className="split-tag split-right">Proposed masterplan</span>
          </div>
        </>
      )}

      {profileEnabled() && <output hidden ref={profileOutput} data-testid="map-performance" />}
      <div className="map-study-label">
        <strong>Kumbhar Wada</strong>
        <span>Dharavi · {props.study?.contextBuildings.status === 'loaded' ? 'Contextual 3D twin' : 'Urban digital twin'}</span>
      </div>
      <div className="map-view-tools">
        <div className="map-switcher" role="group" aria-label="Scene view">
          <button aria-pressed={!props.splitCompare && props.view === 'before'} onClick={() => { props.onSplitCompare?.(false); props.onView('before'); }}>Existing</button>
          <button aria-pressed={!props.splitCompare && props.view === 'phase'} disabled={!props.planReady} onClick={() => { props.onSplitCompare?.(false); props.onView('phase'); }}>Timeline</button>
          <button aria-pressed={!props.splitCompare && props.view === 'final'} disabled={!props.planReady} onClick={() => { props.onSplitCompare?.(false); props.onView('final'); }}>Final</button>
          {props.onSplitCompare && (
            <button aria-pressed={!!props.splitCompare} disabled={!props.planReady} onClick={() => props.onSplitCompare?.(!props.splitCompare)}>Before | After</button>
          )}
        </div>
        <div className="map-switcher" role="group" aria-label="Rendering mode">
          {(Object.keys(sceneModes) as SceneMode[]).map((mode) => (
            <button key={mode} aria-pressed={props.mode === mode} disabled={mode === 'satellite' && !imagery}
              onClick={() => props.onMode(mode)}>{sceneModes[mode]}</button>
          ))}
        </div>
        <div className="map-switcher" role="group" aria-label="Camera projection">
          <button aria-pressed={threeD} onClick={() => setThreeD(!threeD)}>{threeD ? '3D' : '2D'}</button>
          <button onClick={() => mapRef.current?.easeTo({ ...streetView, zoom: 17.2, duration: motionTime(520) })} disabled={!ready}>Street 3D</button>
        </div>
      </div>
      <div className="map-fit">
        <button type="button" className="map-button" disabled={!ready} onClick={() => fit(340, true)}>Fit study area</button>
        <button type="button" className="map-button" disabled={!ready} onClick={toggleFullscreen}>{isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}</button>
        {props.selected && (
          <button type="button" className="map-button" disabled={!ready || (props.selected.kind !== 'block' && !props.selected.blockId)}
            onClick={focusBlock}>Focus block</button>
        )}
      </div>
      {!ready && <div className="map-notice" role="status">{error || 'Loading published Dharavi geography…'}</div>}
      {sourceError && ready && <div className="map-notice" role="status">A published map layer could not be rendered.</div>}
      {contextLost && <div className="map-notice" role="status">The graphics context was interrupted. The map will resume when it is restored.</div>}
      {ready && <ul className="map-legend" aria-label="Building provenance and phases">
        {props.layers.buildings && <li><span style={{ background: phaseColors.existing }} />Existing · illustrative 4 m</li>}
        {props.layers.context && props.study?.contextBuildings.status === 'loaded' && <li><span style={{ background: '#dcd7cd' }} />OSM context</li>}
        {props.phases.size > 0 && props.layers.active && <li><span style={{ background: phaseColors.active }} />Construction</li>}
        {props.phases.size > 0 && props.layers.complete && <li><span style={{ background: phaseColors.complete }} />Rehabilitation · concept</li>}
      </ul>}
      <div className="map-source">
        {props.mode === 'satellite' && imagery
          ? [imagery.label, acquisition, imagery.attribution].filter(Boolean).join(' · ')
          : 'Published Dharavi vectors'}
        {' · Google Open Buildings V3 · © OpenStreetMap contributors'}
      </div>
    </section>
  );
}
