import { useEffect, useRef, useState } from 'react';
import { Map as MapLibreMap, NavigationControl, ScaleControl, setWorkerUrl, type Map as MapInstance } from 'maplibre-gl';
import mapWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import {
  computeGeoJsonBounds, DHARAVI_CENTER, fetchGeoJsonLayer, fetchSatelliteMetadata,
  SPATIAL_ASSET_PATHS, type GeoJsonResult,
} from '../components/spatial/spatialData';
import type { Phase, Selection } from './model';
import { addTwinLayers, drawTwin, enrichFootprints, setTwinGeometry, twinLayerIds, type SceneFrame } from './TwinLayers';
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
  onSelect: (selection: Selection | null) => void;
  onMode: (mode: SceneMode) => void;
  onView: (view: SceneView) => void;
}

function addVector(map: MapInstance, source: string, result: GeoJsonResult, promoteId?: string) {
  if (result.status === 'loaded') map.addSource(source, { type: 'geojson', data: result.data, promoteId });
}

function addStudyLayers(map: MapInstance, study: StudyData) {
  if (study.satellite.status === 'loaded') {
    map.addSource('satellite', {
      type: 'image', url: study.satellite.imageUrl, coordinates: study.satellite.metadata.coordinates,
    });
    map.addLayer({ id: 'imagery', type: 'raster', source: 'satellite', paint: { 'raster-resampling': 'linear' } });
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
  addTwinLayers(map);
}

function updateStyle(map: MapInstance, { mode, layers }: Props) {
  const satellite = mode === 'satellite' && !!map.getLayer('imagery');
  const update = (id: string, property: Parameters<MapInstance['setPaintProperty']>[1], value: string | number) => {
    if (map.getLayer(id)) map.setPaintProperty(id, property, value);
  };
  if (map.getLayer('imagery')) map.setLayoutProperty('imagery', 'visibility', satellite ? 'visible' : 'none');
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
  const bounds = useRef<[[number, number], [number, number]] | null>(null);
  const profileOutput = useRef<HTMLOutputElement>(null);
  const profile = useRef<ReturnType<typeof startSceneProfile>>();
  const fitted = useRef(true);
  const lastFrame = useRef<SceneFrame | null>(null);
  const lastMode = useRef(props.mode);
  const satellite = props.study?.satellite.status === 'loaded' ? props.study.satellite.metadata : undefined;
  const date = satellite?.acquisition_datetime ? new Date(satellite.acquisition_datetime) : null;
  const acquisition = date && !Number.isNaN(date.valueOf())
    ? new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'UTC' }).format(date) : '';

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
    let map: MapInstance;
    try {
      map = new MapLibreMap({
        container: container.current, center: DHARAVI_CENTER, zoom: 15, maxZoom: 20,
        minZoom: 13, maxPitch: 62, ...cameraMode(latest.current.mode),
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
    };
  }, [props.study]);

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
    if (!ready || !mapRef.current?.getLayer('proposed-volumes') || contextLost) return;
    const frame: SceneFrame = {
      plan: props.twinPlan, period: props.view === 'before' ? -1 : props.period, phases: props.phases,
      mode: props.mode, selected: props.selected, speed: props.speed, showBuildings: props.layers.buildings,
      showActive: props.layers.active, showComplete: props.layers.complete,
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
        <button type="button" className="map-button" disabled={!ready} onClick={() => fit(340, true)}>Fit study area</button>
        {props.selected && <button type="button" className="map-button" disabled={!ready || (props.selected.kind !== 'block' && !props.selected.blockId)}
          onClick={focusBlock}>Focus block</button>}
      </div>
      {!ready && <div className="map-notice" role="status">{error || 'Loading published Dharavi geography…'}</div>}
      {sourceError && ready && <div className="map-notice" role="status">A published map layer could not be rendered.</div>}
      {contextLost && <div className="map-notice" role="status">The graphics context was interrupted. The map will resume when it is restored.</div>}
      {ready && <ul className="map-legend" aria-label="Building provenance and phases">
        {props.layers.buildings && <li><span style={{ background: phaseColors.existing }} />Existing · illustrative 4 m</li>}
        {props.phases.size > 0 && props.layers.active && <li><span style={{ background: phaseColors.active }} />Construction</li>}
        {props.phases.size > 0 && props.layers.complete && <li><span style={{ background: phaseColors.complete }} />Rehabilitation · concept</li>}
      </ul>}
      <div className="map-source">
        {props.mode === 'satellite' && satellite
          ? ['Copernicus Sentinel-2', satellite.source_resolution_m ? `${satellite.source_resolution_m} m` : '', acquisition, satellite.attribution].filter(Boolean).join(' · ')
          : 'Published Dharavi vectors'}
        {' · Google Open Buildings V3 · © OpenStreetMap contributors'}
      </div>
    </section>
  );
}
