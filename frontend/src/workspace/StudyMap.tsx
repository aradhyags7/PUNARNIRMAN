import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Map as MapLibreMap, NavigationControl, ScaleControl, setWorkerUrl, type Map as MapInstance } from 'maplibre-gl';
import mapWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import {
  computeGeoJsonBounds, DHARAVI_CENTER, fetchGeoJsonLayer, fetchSatelliteMetadata,
  SPATIAL_ASSET_PATHS, type GeoJsonResult,
} from '../components/spatial/spatialData';
import type { Phase, Selection } from './model';
import {
  addTwinLayers, cleanupTwinLayers, drawTwin, enrichFootprints, setThreeLayerToggles,
  setThreeSunTimeHours, setTwinGeometry, twinLayerIds, type SceneFrame,
} from './TwinLayers';
import type { QualityTier } from './three/autoQuality';
import {
  CAMERA_MAX_PITCH, CAMERA_MAX_ZOOM, CAMERA_MIN_ZOOM, computeSatelliteTiltPaint,
  DEFAULT_SUN_TIME_HOURS, DEFAULT_THREE_LAYER_TOGGLES, FOG_COLORS, isLowQualityRequested,
  SATELLITE_RASTER_CONTRAST, SATELLITE_RASTER_OPACITY, SATELLITE_RASTER_SATURATION,
  USE_THREE_BUILDINGS, type ThreeLayerToggles,
} from './three/config';
import { loadTwinCatalog, sceneModes, type SceneMode, type SceneView, type TwinPlan } from './twinModel';
import { profileEnabled, startSceneProfile } from './sceneProfile';

setWorkerUrl(mapWorkerUrl);

export const layerLabels = {
  buildings: 'Building footprints', blocks: 'Redevelopment blocks', roads: 'Roads',
  approved: 'Scenario-eligible areas', restricted: 'Restricted / unknown land',
  existing: 'Existing blocks', active: 'Active construction', complete: 'Completed rehabilitation',
  facilities: 'Essential facilities',
};
export type Layer = keyof typeof layerLabels;
export type Layers = Record<Layer, boolean>;
export const defaultLayers: Layers = {
  buildings: true, blocks: true, roads: true, approved: true, restricted: false,
  existing: true, active: true, complete: true, facilities: false,
};
export type StudyData = Awaited<ReturnType<typeof loadStudy>>;

export async function loadStudy(signal: AbortSignal) {
  const [boundary, blocks, buildings, roads, satellite, twin] = await Promise.all([
    fetchGeoJsonLayer(SPATIAL_ASSET_PATHS.boundary, signal),
    fetchGeoJsonLayer(SPATIAL_ASSET_PATHS.blocks, signal),
    fetchGeoJsonLayer(SPATIAL_ASSET_PATHS.buildings, signal),
    fetchGeoJsonLayer(SPATIAL_ASSET_PATHS.roads, signal),
    fetchSatelliteMetadata(SPATIAL_ASSET_PATHS.satelliteMetadata, signal),
    loadTwinCatalog(signal),
  ]);
  return { boundary, blocks, buildings, roads, satellite, twin };
}

const phaseColors: Record<Phase, string> = { existing: '#c4bbac', active: '#c88a38', complete: '#64a797' };
const heightView = { pitch: 48, bearing: -10 };
const phaseLayers = ['existing', 'active', 'complete'] as const;
const visibilityLayers: Record<Layer, string[]> = {
  buildings: ['footprints', 'selected-building'], blocks: ['block-fill', 'block-line', 'selected-block'],
  roads: ['road-lines'], approved: ['model-area'], restricted: ['restricted-area'],
  existing: ['phase-existing'], active: ['phase-active'], complete: ['phase-complete'], facilities: [],
};

interface Props {
  study: StudyData | null;
  mode: SceneMode;
  view: SceneView;
  twinPlan: TwinPlan;
  planReady: boolean;
  period: number;
  speed: number;
  layers: Layers;
  phases: ReadonlyMap<string, Phase>;
  modelled: ReadonlySet<string>;
  selected: Selection | null;
  threeToggles?: ThreeLayerToggles;
  sunTimeHours?: number;
  onThreeAutoQuality?: (tier: QualityTier) => void;
  onSelect: (selection: Selection | null) => void;
  onMode: (mode: SceneMode) => void;
  onView: (view: SceneView) => void;
}

function addVector(map: MapInstance, source: string, result: GeoJsonResult, promoteId?: string) {
  if (result.status === 'loaded') map.addSource(source, { type: 'geojson', data: result.data, promoteId });
}

function addStudyLayers(map: MapInstance, study: StudyData, twinCallbacks?: Parameters<typeof addTwinLayers>[4]) {
  if (study.satellite.status === 'loaded') {
    map.addSource('satellite', {
      type: 'image', url: study.satellite.imageUrl, coordinates: study.satellite.metadata.coordinates,
    });
    map.addLayer({
      id: 'imagery',
      type: 'raster',
      source: 'satellite',
      paint: {
        'raster-resampling': 'linear',
        'raster-opacity': SATELLITE_RASTER_OPACITY,
        'raster-saturation': SATELLITE_RASTER_SATURATION,
        'raster-contrast': SATELLITE_RASTER_CONTRAST,
      },
    });
  }
  addVector(map, 'boundary', study.boundary);
  addVector(map, 'blocks', study.blocks, 'block_id');
  const existing = study.buildings.status === 'loaded'
    ? { status: 'loaded' as const, data: enrichFootprints(study.buildings.data, study.twin) } : study.buildings;
  addVector(map, 'buildings', existing, 'building_id');
  addVector(map, 'roads', study.roads);

  if (map.getSource('boundary')) {
    map.addLayer({
      id: 'study-fill', type: 'fill', source: 'boundary',
      paint: { 'fill-color': '#c1b7a7', 'fill-opacity': 0.19 },
    });
  }
  if (map.getSource('blocks')) {
    map.addLayer({
      id: 'block-fill', type: 'fill', source: 'blocks',
      paint: { 'fill-color': '#426e77', 'fill-opacity': 0.05 },
    });
    map.addLayer({
      id: 'restricted-area', type: 'line', source: 'blocks',
      filter: ['in', ['get', 'land_status'], ['literal', ['restricted', 'unknown']]],
      paint: { 'line-color': '#a8584b', 'line-width': 1.8, 'line-dasharray': [2, 1] },
    });
    map.addLayer({
      id: 'model-area', type: 'fill', source: 'blocks',
      paint: {
        'fill-color': '#74bca2',
        'fill-opacity': ['case', ['boolean', ['feature-state', 'modelled'], false], 0.09, 0],
      },
    });
    for (const phase of phaseLayers) {
      map.addLayer({
        id: `phase-${phase}`, type: 'fill', source: 'blocks',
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
      id: 'footprints', type: 'fill', source: 'buildings',
      paint: { 'fill-color': '#edf1ed', 'fill-outline-color': '#343f43', 'fill-opacity': 0.35 },
    });
  }
  if (map.getSource('roads')) {
    map.addLayer({
      id: 'road-lines', type: 'line', source: 'roads',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#eee4c8', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.4, 18, 2.4], 'line-opacity': 0.9 },
    });
  }
  if (map.getSource('blocks')) {
    map.addLayer({
      id: 'block-line', type: 'line', source: 'blocks',
      paint: { 'line-color': '#f3f7ee', 'line-width': 1.25, 'line-opacity': 0.84 },
    });
  }
  if (map.getSource('boundary')) {
    map.addLayer({
      id: 'study-outline', type: 'line', source: 'boundary',
      paint: { 'line-color': '#def7e8', 'line-width': 2, 'line-dasharray': [2, 1] },
    });
  }
  for (const [id, source, property] of [
    ['selected-block', 'blocks', 'block_id'], ['selected-building', 'buildings', 'building_id'],
  ]) {
    if (map.getSource(source)) {
      map.addLayer({
        id, type: 'line', source, filter: ['==', ['get', property], ''],
        paint: { 'line-color': '#ffefab', 'line-width': 3.4 },
      });
    }
  }
  void addTwinLayers(
    map,
    existing.status === 'loaded' ? existing.data : null,
    study.roads.status === 'loaded' ? study.roads.data : null,
    study.blocks.status === 'loaded' ? study.blocks.data : null,
    twinCallbacks,
  );
}

function updateStyle(map: MapInstance, { mode, layers }: Props) {
  const satellite = mode === 'satellite' && !!map.getLayer('imagery');
  const update = (id: string, property: Parameters<MapInstance['setPaintProperty']>[1], value: string | number) => {
    if (map.getLayer(id)) map.setPaintProperty(id, property, value);
  };
  if (map.getLayer('imagery')) {
    map.setLayoutProperty('imagery', 'visibility', satellite ? 'visible' : 'none');
    if (USE_THREE_BUILDINGS) {
      const pitchPaint = computeSatelliteTiltPaint(map.getPitch());
      update('imagery', 'raster-opacity', pitchPaint.opacity);
      update('imagery', 'raster-saturation', pitchPaint.saturation);
      update('imagery', 'raster-contrast', SATELLITE_RASTER_CONTRAST);
    }
  }
  update('background', 'background-color', satellite ? '#cbd1c8' : '#ebe9e3');
  update('footprints', 'fill-color', satellite ? '#e7e9dd' : '#b7afa0');
  update('footprints', 'fill-outline-color', satellite ? '#444943' : '#ad9f8c');
  update('footprints', 'fill-opacity', satellite ? 0.18 : 0.3);
  update('road-lines', 'line-color', satellite ? '#eee4c8' : '#fdfcf6');
  update('block-line', 'line-color', satellite ? '#f3f7ee' : '#8c8a77');
  update('study-outline', 'line-color', satellite ? '#def7e8' : '#837e69');
  for (const id of Object.keys(visibilityLayers) as Layer[]) {
    for (const layer of visibilityLayers[id]) {
      if (map.getLayer(layer)) map.setLayoutProperty(layer, 'visibility', layers[id] ? 'visible' : 'none');
    }
  }
  if (USE_THREE_BUILDINGS && map.getLayer('road-lines')) {
    map.setLayoutProperty('road-lines', 'visibility', 'none');
  }
  if (USE_THREE_BUILDINGS) {
    for (const flatPhaseId of ['phase-active', 'phase-complete']) {
      if (map.getLayer(flatPhaseId)) {
        map.setLayoutProperty(flatPhaseId, 'visibility', 'none');
      }
    }
  }
  if (USE_THREE_BUILDINGS && !isLowQualityRequested() && typeof map.setSky === 'function') {
    const horizon = FOG_COLORS[mode];
    map.setSky({
      'sky-color': mode === 'satellite' ? '#c5d1da' : '#dce4ea',
      'horizon-color': horizon,
      'fog-color': horizon,
      'sky-horizon-blend': 0.55,
      'horizon-fog-blend': 0.85,
      'fog-ground-blend': 0.5,
    });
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

function cameraMode(mode: SceneMode) {
  return mode === 'satellite' ? { pitch: 0, bearing: 0 } : heightView;
}

function motionTime(duration: number) {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : duration;
}

export function StudyMap(props: Props) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapInstance | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const [error, setError] = useState('');
  const [sourceError, setSourceError] = useState(false);
  const [contextLost, setContextLost] = useState(false);
  const [ready, setReady] = useState(false);
  const [threeReady, setThreeReady] = useState(!USE_THREE_BUILDINGS);
  const [qualityToast, setQualityToast] = useState('');
  const [fallbackNotice, setFallbackNotice] = useState('');
  const [flyThroughActive, setFlyThroughActive] = useState(false);
  // Start collapsed; useLayoutEffect syncs to actual viewport size before first paint.
  const [legendOpen, setLegendOpen] = useState(false);
  const legendTouched = useRef(false);
  // Run synchronously before paint so the legend reflects the real viewport width
  // even when DevTools device emulation sets a narrow viewport at mount time.
  useLayoutEffect(() => {
    if (typeof window === 'undefined') return;
    setLegendOpen(window.innerWidth >= 1400 && window.innerHeight >= 800);
  }, []);
  const bounds = useRef<[[number, number], [number, number]] | null>(null);
  const profileOutput = useRef<HTMLOutputElement>(null);
  const profile = useRef<ReturnType<typeof startSceneProfile>>();
  const fitted = useRef(true);
  const lastFrame = useRef<SceneFrame | null>(null);
  const lastMode = useRef(props.mode);
  const flyTimer = useRef<number>(0);
  const flyLegIndex = useRef<number>(0);
  const satellite = props.study?.satellite.status === 'loaded' ? props.study.satellite.metadata : undefined;
  const date = satellite?.acquisition_datetime ? new Date(satellite.acquisition_datetime) : null;
  const acquisition = date && !Number.isNaN(date.valueOf())
    ? new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'UTC' }).format(date) : '';

  function stopFlyThrough() {
    if (flyTimer.current) {
      window.clearTimeout(flyTimer.current);
      flyTimer.current = 0;
    }
    setFlyThroughActive(false);
  }

  function applyCameraPreset(preset: 'overview' | 'aerial' | 'street') {
    const map = mapRef.current;
    if (!map) return;
    stopFlyThrough();
    fitted.current = false;
    if (preset === 'overview') {
      fit(520, true);
      return;
    }
    if (preset === 'aerial') {
      const blocks = latest.current.study?.blocks;
      const preferredBlockId = [...latest.current.phases.entries()].find(([, p]) => p !== 'existing')?.[0];
      const feature = blocks?.status === 'loaded'
        ? (blocks.data.features.find((f) => f.properties?.block_id === preferredBlockId) ?? blocks.data.features[0])
        : undefined;
      const extent = feature ? computeGeoJsonBounds({ type: 'FeatureCollection', features: [feature] }) : null;
      if (extent) {
        map.fitBounds(extent, {
          pitch: Math.min(CAMERA_MAX_PITCH, 48),
          bearing: -16,
          duration: motionTime(680),
          maxZoom: Math.min(CAMERA_MAX_ZOOM, 17.8),
          padding: { left: 48, right: 48, top: 96, bottom: 78 },
        });
      } else {
        map.easeTo({
          center: DHARAVI_CENTER,
          zoom: Math.min(CAMERA_MAX_ZOOM, 16.8),
          pitch: Math.min(CAMERA_MAX_PITCH, 48),
          bearing: -16,
          duration: motionTime(680),
        });
      }
      return;
    }
    // Street level preset (bounded within CAMERA_MAX_ZOOM and CAMERA_MAX_PITCH)
    map.easeTo({
      center: [72.8532, 19.0427],
      zoom: Math.min(CAMERA_MAX_ZOOM, 18.4),
      pitch: Math.min(CAMERA_MAX_PITCH, 62),
      bearing: 28,
      duration: motionTime(720),
    });
  }

  function toggleFlyThrough() {
    if (flyThroughActive) {
      stopFlyThrough();
      return;
    }
    if (!mapRef.current) return;
    flyLegIndex.current = 0;
    setFlyThroughActive(true);
  }

  function fit(duration: number, reset = false) {
    if (bounds.current && mapRef.current) {
      const map = mapRef.current;
      fitted.current = true;
      const orientation = reset ? cameraMode(latest.current.mode) : { pitch: map.getPitch(), bearing: map.getBearing() };
      const camera = map.cameraForBounds(bounds.current, {
        ...orientation, padding: { top: 49, bottom: 46, left: 32, right: 32 }, maxZoom: 17.5,
      });
      if (camera?.zoom !== undefined) {
        const oblique = orientation.pitch > 10 && map.getContainer().clientWidth > 540;
        map.easeTo({
          ...camera, ...orientation, zoom: camera.zoom + (oblique ? 0.56 : 0),
          offset: oblique ? [12, -20] : [0, 0], duration: motionTime(duration),
        });
      }
    }
  }

  function focusBlock() {
    const selected = latest.current.selected;
    const blocks = latest.current.study?.blocks;
    const id = selected?.kind === 'block' ? selected.id : selected?.blockId;
    const feature = id && blocks?.status === 'loaded'
      ? blocks.data.features.find((item) => item.properties?.block_id === id) : undefined;
    const map = mapRef.current;
    if (!feature || !map) return;
    const extent = computeGeoJsonBounds({ type: 'FeatureCollection', features: [feature] });
    if (!extent) return;
    fitted.current = false;
    map.fitBounds(extent, {
      pitch: map.getPitch(), bearing: map.getBearing(), duration: motionTime(560), linear: true,
      maxZoom: 18.5, padding: { left: 44, right: 44, top: 104, bottom: 82 },
    });
  }

  useEffect(() => {
    if (!container.current || !props.study) return;
    const data = props.study;
    setThreeReady(!USE_THREE_BUILDINGS);
    setFallbackNotice('');
    let map: MapInstance;
    try {
      map = new MapLibreMap({
        container: container.current, center: DHARAVI_CENTER, zoom: 15, maxZoom: CAMERA_MAX_ZOOM,
        minZoom: CAMERA_MIN_ZOOM, maxPitch: CAMERA_MAX_PITCH, ...cameraMode(latest.current.mode),
        maxTileCacheSize: 48,
        style: {
          version: 8, sources: {},
          layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#d5ded8' } }],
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
    map.on('movestart', (event) => {
      if (event.originalEvent) {
        fitted.current = false;
        stopFlyThrough();
      }
    });
    map.on('pitch', () => {
      if (USE_THREE_BUILDINGS && latest.current.mode === 'satellite' && map.getLayer('imagery')) {
        const pitchPaint = computeSatelliteTiltPaint(map.getPitch());
        map.setPaintProperty('imagery', 'raster-opacity', pitchPaint.opacity);
        map.setPaintProperty('imagery', 'raster-saturation', pitchPaint.saturation);
      }
    });
    map.addControl(new NavigationControl({ showCompass: true }), 'top-right');
    map.addControl(new ScaleControl({ unit: 'metric' }), 'bottom-left');
    const observer = new ResizeObserver(() => {
      if (!container.current?.clientHeight || !container.current.clientWidth) return;
      map.resize();
      if (fitted.current) fit(0);
      if (!legendTouched.current && typeof window !== 'undefined') {
        setLegendOpen(window.innerWidth >= 1400 && window.innerHeight >= 800);
      }
    });
    observer.observe(container.current);
    map.on('load', () => {
      try {
        addStudyLayers(map, data, {
          initialToggles: latest.current.threeToggles ?? DEFAULT_THREE_LAYER_TOGGLES,
          initialSunHours: latest.current.sunTimeHours ?? DEFAULT_SUN_TIME_HOURS,
          onReady: () => setThreeReady(true),
          onAutoQuality: (tier, message) => {
            setQualityToast(message);
            latest.current.onThreeAutoQuality?.(tier);
          },
          onFallback: (message) => {
            setFallbackNotice(message);
            setThreeReady(true);
          },
        });
        if (data.boundary.status === 'loaded') bounds.current = computeGeoJsonBounds(data.boundary.data);
        updateStyle(map, latest.current);
        updateBlockStates(map, latest.current);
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
      stopFlyThrough();
      observer.disconnect();
      profile.current?.dispose();
      profile.current = undefined;
      cleanupTwinLayers(map);
      map.remove();
      mapRef.current = null;
      lastFrame.current = null;
    };
  }, [props.study]);

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !props.threeToggles) return;
    setThreeLayerToggles(map, props.threeToggles);
  }, [props.threeToggles, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || typeof props.sunTimeHours !== 'number') return;
    setThreeSunTimeHours(map, props.sunTimeHours);
  }, [props.sunTimeHours, ready]);

  useEffect(() => {
    if (!flyThroughActive || !mapRef.current) return;
    const map = mapRef.current;
    const waypoints: Array<{ center: [number, number]; zoom: number; pitch: number; bearing: number }> = [
      { center: DHARAVI_CENTER, zoom: 16.0, pitch: 44, bearing: -15 },
      { center: [72.8528, 19.0434], zoom: 17.5, pitch: 54, bearing: 25 },
      { center: [72.8535, 19.0422], zoom: 17.8, pitch: 58, bearing: -35 },
      { center: [72.8532, 19.0427], zoom: 18.4, pitch: 62, bearing: 10 },
    ];
    let active = true;
    const stepNext = () => {
      if (!active || !mapRef.current) return;
      const wp = waypoints[flyLegIndex.current % waypoints.length];
      flyLegIndex.current += 1;
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const legDuration = reduced ? 0 : 3800;
      const stepDelay = reduced ? 2400 : 3950;
      fitted.current = false;
      map.easeTo({
        center: wp.center,
        zoom: Math.max(CAMERA_MIN_ZOOM, Math.min(CAMERA_MAX_ZOOM, wp.zoom)),
        pitch: Math.min(CAMERA_MAX_PITCH, wp.pitch),
        bearing: wp.bearing,
        duration: legDuration,
        essential: true,
      });
      flyTimer.current = window.setTimeout(stepNext, stepDelay);
    };
    stepNext();
    return () => {
      active = false;
      if (flyTimer.current) {
        window.clearTimeout(flyTimer.current);
        flyTimer.current = 0;
      }
    };
  }, [flyThroughActive]);

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    updateStyle(map, latest.current);
    if ((props.mode === 'satellite') !== (lastMode.current === 'satellite')) {
      map.easeTo({ ...cameraMode(props.mode), duration: motionTime(580) });
    }
    lastMode.current = props.mode;
  }, [props.mode, props.layers, ready]);
  useEffect(() => {
    if (ready && mapRef.current) updateBlockStates(mapRef.current, latest.current);
  }, [props.phases, props.modelled, props.selected, ready]);
  useEffect(() => {
    if (ready && mapRef.current) setTwinGeometry(mapRef.current, props.twinPlan);
  }, [props.twinPlan, ready]);
  useEffect(() => {
    const proposedLayerId = USE_THREE_BUILDINGS ? 'proposed-footprints' : 'proposed-volumes';
    if (!ready || !mapRef.current?.getLayer(proposedLayerId) || contextLost) return;
    const frame: SceneFrame = {
      plan: props.twinPlan, period: props.view === 'before' ? -1 : props.period, phases: props.phases,
      mode: props.mode, selected: props.selected, speed: props.speed, showBuildings: props.layers.buildings,
      showRoads: props.layers.roads, showActive: props.layers.active, showComplete: props.layers.complete,
    };
    const animate = motionTime(1) !== 0;
    const previous = lastFrame.current;
    const stop = drawTwin(mapRef.current, frame, previous, animate);
    if (previous?.period !== frame.period && frame.period >= 0) {
      const animated = animate && !!previous && (previous.plan === frame.plan || previous.period === -1)
        && previous.period + 1 === frame.period;
      profile.current?.periodChange(animated, animated ? 700 / frame.speed : 0);
    }
    lastFrame.current = frame;
    return stop;
  }, [props.twinPlan, props.period, props.phases, props.view, props.mode, props.selected, props.speed, props.layers, ready, contextLost]);

  return (
    <section className="map-stage" aria-label="Dharavi planning map">
      <div className="map-container" ref={container} />
      {USE_THREE_BUILDINGS && <div className={`three-fade-veil${threeReady ? ' is-ready' : ''}`} aria-hidden="true" />}
      {profileEnabled() && <output hidden ref={profileOutput} data-testid="map-performance" />}
      <div className="map-study-label"><strong>Kumbhar Wada</strong><span>Dharavi · Urban digital twin</span></div>
      <div className="map-view-tools">
        <div className="map-switcher" role="group" aria-label="Scene view">
          <button aria-pressed={props.view === 'before'} onClick={() => props.onView('before')}>Existing</button>
          <button aria-pressed={props.view === 'phase'} disabled={!props.planReady} onClick={() => props.onView('phase')}>Timeline</button>
          <button aria-pressed={props.view === 'final'} disabled={!props.planReady} onClick={() => props.onView('final')}>Final</button>
        </div>
        <div className="map-switcher" role="group" aria-label="Rendering mode">
          {(Object.keys(sceneModes) as SceneMode[]).map((mode) => (
            <button key={mode} aria-pressed={props.mode === mode} disabled={mode === 'satellite' && !satellite}
              onClick={() => props.onMode(mode)}>{sceneModes[mode]}</button>
          ))}
        </div>
      </div>
      <div className="map-fit">
        <div className="map-switcher" role="group" aria-label="Camera presets">
          <button type="button" disabled={!ready} onClick={() => applyCameraPreset('overview')}>Overview</button>
          <button type="button" disabled={!ready} onClick={() => applyCameraPreset('aerial')}>Aerial</button>
          <button type="button" disabled={!ready} onClick={() => applyCameraPreset('street')}>Street level</button>
          <button type="button" aria-pressed={flyThroughActive} disabled={!ready} onClick={toggleFlyThrough}>
            {flyThroughActive ? 'Stop' : 'Fly-through'}
          </button>
        </div>
        <button type="button" className="map-button" disabled={!ready} onClick={() => { stopFlyThrough(); fit(340, true); }}>Fit study area</button>
        {props.selected && <button type="button" className="map-button" disabled={!ready || (props.selected.kind !== 'block' && !props.selected.blockId)}
          onClick={() => { stopFlyThrough(); focusBlock(); }}>Focus block</button>}
      </div>
      {!ready && <div className="map-notice" role="status">{error || 'Loading published Dharavi geography…'}</div>}
      {ready && USE_THREE_BUILDINGS && !threeReady && (
        <div className="three-loading-pill" role="status">Preparing 3D buildings…</div>
      )}
      {sourceError && ready && <div className="map-notice" role="status">A published map layer could not be rendered.</div>}
      {fallbackNotice && ready && <div className="map-toast" role="status"><span>{fallbackNotice}</span><button type="button" onClick={() => setFallbackNotice('')}>Dismiss</button></div>}
      {qualityToast && ready && !fallbackNotice && <div className="map-toast" role="status"><span>{qualityToast}</span><button type="button" onClick={() => setQualityToast('')}>Dismiss</button></div>}
      {contextLost && <div className="map-notice" role="status">The graphics context was interrupted. The map will resume when it is restored.</div>}
      {ready && <div className="map-legend-wrap">
        <button
          type="button"
          className="map-legend-toggle"
          aria-expanded={legendOpen}
          onClick={() => {
            legendTouched.current = true;
            setLegendOpen((open) => !open);
          }}
        >
          Legend {legendOpen ? '▾' : '▸'}
        </button>
        {legendOpen && <ul className="map-legend" aria-label="Building provenance and phases">
          {props.layers.buildings && <li><span style={{ background: phaseColors.existing }} />{USE_THREE_BUILDINGS ? 'Existing · procedural storeys, roofs, facade windows/doors & roof props (illustrative)' : 'Existing · illustrative 4 m'}</li>}
          {USE_THREE_BUILDINGS && props.layers.buildings && <li><span style={{ background: '#dbd4c6' }} />Uncovered ground (no detected footprint)</li>}
          {USE_THREE_BUILDINGS && props.layers.roads && <li><span style={{ background: '#9ca0a6' }} />Roads · OSM highway widths</li>}
          {props.phases.size > 0 && props.layers.active && <li><span style={{ background: phaseColors.active }} />Construction</li>}
          {props.phases.size > 0 && props.layers.complete && <li><span style={{ background: phaseColors.complete }} />{USE_THREE_BUILDINGS ? 'Rehabilitation · concept towers, pavers & landscaping' : 'Rehabilitation · concept'}</li>}
        </ul>}
      </div>}
      <div className="map-source">
        {props.mode === 'satellite' && satellite
          ? ['Copernicus Sentinel-2', satellite.source_resolution_m ? `${satellite.source_resolution_m} m` : '', acquisition, satellite.attribution].filter(Boolean).join(' · ')
          : 'Published Dharavi vectors'}
        {' · Google Open Buildings V3 · © OpenStreetMap contributors'}
      </div>
    </section>
  );
}
