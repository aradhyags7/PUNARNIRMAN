import { useEffect, useRef, useState } from 'react';
import { Map as MapLibreMap, NavigationControl, ScaleControl, setWorkerUrl, type Map as MapInstance } from 'maplibre-gl';
import mapWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import {
  computeGeoJsonBounds, DHARAVI_CENTER, fetchGeoJsonLayer, fetchSatelliteMetadata,
  SPATIAL_ASSET_PATHS, type GeoJsonResult,
} from '../components/spatial/spatialData';
import type { Phase, Selection } from './model';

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
export type Basemap = 'satellite' | 'street';
export type StudyData = Awaited<ReturnType<typeof loadStudy>>;

export async function loadStudy(signal: AbortSignal) {
  const [boundary, blocks, buildings, roads, satellite] = await Promise.all([
    fetchGeoJsonLayer(SPATIAL_ASSET_PATHS.boundary, signal),
    fetchGeoJsonLayer(SPATIAL_ASSET_PATHS.blocks, signal),
    fetchGeoJsonLayer(SPATIAL_ASSET_PATHS.buildings, signal),
    fetchGeoJsonLayer(SPATIAL_ASSET_PATHS.roads, signal),
    fetchSatelliteMetadata(SPATIAL_ASSET_PATHS.satelliteMetadata, signal),
  ]);
  return { boundary, blocks, buildings, roads, satellite };
}

const phaseColors: Record<Phase, string> = { existing: '#72a7c6', active: '#efa64d', complete: '#48b998' };
const phaseLayers = ['existing', 'active', 'complete'] as const;
const visibilityLayers: Record<Layer, string[]> = {
  buildings: ['footprints', 'selected-building'], blocks: ['block-fill', 'block-line', 'selected-block'],
  roads: ['road-lines'], approved: ['model-area'], restricted: ['restricted-area'],
  existing: ['phase-existing'], active: ['phase-active'], complete: ['phase-complete'], facilities: [],
};

interface Props {
  study: StudyData | null;
  basemap: Basemap;
  layers: Layers;
  phases: ReadonlyMap<string, Phase>;
  modelled: ReadonlySet<string>;
  selected: Selection | null;
  onSelect: (selection: Selection | null) => void;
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
  addVector(map, 'buildings', study.buildings, 'building_id');
  addVector(map, 'roads', study.roads);

  if (map.getSource('boundary')) {
    map.addLayer({
      id: 'study-fill', type: 'fill', source: 'boundary',
      paint: { 'fill-color': '#dfe9e8', 'fill-opacity': 0.12 },
    });
  }
  if (map.getSource('blocks')) {
    map.addLayer({
      id: 'block-fill', type: 'fill', source: 'blocks',
      paint: { 'fill-color': '#426e77', 'fill-opacity': 0.05 },
    });
    map.addLayer({
      id: 'restricted-area', type: 'fill', source: 'blocks',
      filter: ['in', ['get', 'land_status'], ['literal', ['restricted', 'unknown']]],
      paint: { 'fill-color': '#af655d', 'fill-opacity': 0.20 },
    });
    map.addLayer({
      id: 'model-area', type: 'fill', source: 'blocks',
      paint: {
        'fill-color': '#74bca2',
        'fill-opacity': ['case', ['boolean', ['feature-state', 'modelled'], false], 0.18, 0],
      },
    });
    for (const phase of phaseLayers) {
      map.addLayer({
        id: `phase-${phase}`, type: 'fill', source: 'blocks',
        paint: {
          'fill-color': phaseColors[phase],
          'fill-opacity': ['case', ['==', ['feature-state', 'phase'], phase], phase === 'existing' ? 0.29 : 0.65, 0],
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
}

function updateStyle(map: MapInstance, { basemap, layers }: Props) {
  const satellite = basemap === 'satellite' && !!map.getLayer('imagery');
  const update = (id: string, property: Parameters<MapInstance['setPaintProperty']>[1], value: string | number) => {
    if (map.getLayer(id)) map.setPaintProperty(id, property, value);
  };
  if (map.getLayer('imagery')) map.setLayoutProperty('imagery', 'visibility', satellite ? 'visible' : 'none');
  update('background', 'background-color', satellite ? '#cbd1c8' : '#e7eeef');
  update('footprints', 'fill-color', satellite ? '#e7e9dd' : '#91a3a5');
  update('footprints', 'fill-outline-color', satellite ? '#3a4140' : '#71898a');
  update('footprints', 'fill-opacity', satellite ? 0.22 : 0.65);
  update('road-lines', 'line-color', satellite ? '#eee4c8' : '#fbfcf8');
  update('block-line', 'line-color', satellite ? '#f3f7ee' : '#587578');
  update('study-outline', 'line-color', satellite ? '#def7e8' : '#437060');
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

export function StudyMap(props: Props) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapInstance | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const [error, setError] = useState('');
  const [sourceError, setSourceError] = useState(false);
  const [ready, setReady] = useState(false);
  const bounds = useRef<[[number, number], [number, number]] | null>(null);
  const fitted = useRef(true);
  const satellite = props.study?.satellite.status === 'loaded' ? props.study.satellite.metadata : undefined;
  const date = satellite?.acquisition_datetime ? new Date(satellite.acquisition_datetime) : null;
  const acquisition = date && !Number.isNaN(date.valueOf())
    ? new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'UTC' }).format(date) : '';

  function fit(duration: number) {
    if (bounds.current && mapRef.current) {
      fitted.current = true;
      mapRef.current.fitBounds(bounds.current, { padding: { top: 42, bottom: 60, left: 35, right: 35 }, duration, maxZoom: 17.2 });
    }
  }

  useEffect(() => {
    if (!container.current || !props.study) return;
    const data = props.study;
    let map: MapInstance;
    try {
      map = new MapLibreMap({
        container: container.current, center: DHARAVI_CENTER, zoom: 15, maxZoom: 20,
        minZoom: 12, dragRotate: false, touchPitch: false,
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
    map.on('error', () => setSourceError(true));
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
        fit(0);
        setReady(true);
      } catch {
        setError('The published study layers could not be rendered.');
      }
    });
    map.on('click', (event) => {
      const layerIds = ['footprints', 'block-fill', ...phaseLayers.map((phase) => `phase-${phase}`)]
        .filter((id) => map.getLayer(id));
      const features = layerIds.length ? map.queryRenderedFeatures(event.point, { layers: layerIds }) : [];
      const buildingId = features.find((f) => f.source === 'buildings')?.properties?.building_id;
      const blockId = features.find((f) => f.source === 'blocks')?.properties?.block_id;
      latest.current.onSelect(typeof buildingId === 'string'
        ? { kind: 'building', id: buildingId, blockId }
        : typeof blockId === 'string' ? { kind: 'block', id: blockId } : null);
    });
    return () => {
      observer.disconnect();
      map.remove();
      mapRef.current = null;
    };
  }, [props.study]);

  useEffect(() => {
    if (ready && mapRef.current) updateStyle(mapRef.current, latest.current);
  }, [props.basemap, props.layers, ready]);
  useEffect(() => {
    if (ready && mapRef.current) updateBlockStates(mapRef.current, latest.current);
  }, [props.phases, props.modelled, props.selected, ready]);

  return (
    <section className="map-stage" aria-label="Dharavi planning map">
      <div className="map-container" ref={container} />
      <div className="map-study-label"><strong>Kumbhar Wada</strong><span>Dharavi study area</span></div>
      <div className="map-fit"><button type="button" className="map-button" disabled={!ready} onClick={() => fit(280)}>Fit study area</button></div>
      {!ready && <div className="map-notice" role="status">{error || 'Loading published Dharavi geography…'}</div>}
      {sourceError && ready && <div className="map-notice" role="status">A published map layer could not be rendered.</div>}
      {ready && props.phases.size > 0 && <ul className="map-legend" aria-label="Construction phases">
        {phaseLayers.filter((phase) => props.layers[phase]).map((phase) => (
          <li key={phase}><span style={{ background: phaseColors[phase] }} />{layerLabels[phase]}</li>
        ))}
      </ul>}
      <div className="map-source">
        {props.basemap === 'satellite' && satellite
          ? ['Copernicus Sentinel-2', satellite.source_resolution_m ? `${satellite.source_resolution_m} m` : '', acquisition, satellite.attribution].filter(Boolean).join(' · ')
          : 'Local street view · published Dharavi vectors'}
        {' · Google Open Buildings V3 · © OpenStreetMap contributors'}
      </div>
    </section>
  );
}
