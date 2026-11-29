import { useEffect, useRef, useState } from 'react';
import { Map as MapLibreMap, NavigationControl, ScaleControl, setWorkerUrl,
  type GeoJSONSource, type Map as MapInstance } from 'maplibre-gl';
import mapWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import type { Feature, FeatureCollection, Geometry } from 'geojson';
import { total, type Boundary, type Candidate, type Plan, type Point, type Project } from './contracts';
import { profileEnabled, startSceneProfile } from '../workspace/sceneProfile';
import { fetchSatelliteMetadata, SPATIAL_ASSET_PATHS } from '../components/spatial/spatialData';

setWorkerUrl(mapWorkerUrl);
const initialCenter: Point = [72.8549, 19.0385];
const collection = (features: Feature[] = []): FeatureCollection => ({ type: 'FeatureCollection', features });
const feature = (geometry: Geometry, properties = {}, id?: string | number): Feature => ({
  type: 'Feature', geometry, properties, ...(id !== undefined ? { id } : {}),
});
function polygon(points: Point[]): Boundary | null {
  return points.length >= 3 ? { type: 'Polygon', coordinates: [[...points, points[0]]] } : null;
}

interface Props {
  project: Project | null;
  boundary: Boundary | null;
  draft: Point[];
  candidates: Candidate[];
  drawing: boolean;
  center: Point | null;
  plan: Plan | null;
  period: number;
  speed: number;
  before: boolean;
  comparisonLabel?: 'Existing' | 'Proposed';
  selected: string;
  onPoint: (point: Point) => void;
  onMove: (index: number, point: Point) => void;
  onSelect: (identifier: string) => void;
}

function addLayers(map: MapInstance) {
  for (const name of ['boundary', 'blocks', 'buildings', 'roads', 'railways', 'exclusions', 'facilities', 'transit',
    'construction', 'moves', 'draft', 'vertices']) {
    map.addSource(name, { type: 'geojson', data: collection(), ...(name === 'buildings' ? { buffer: 32 } : {}),
      ...(name === 'construction' ? { promoteId: 'id' } : {}) });
  }
  map.addLayer({ id: 'study-area', type: 'fill', source: 'boundary', paint: { 'fill-color': '#bed1c1', 'fill-opacity': .19 } });
  map.addLayer({ id: 'roads-line', type: 'line', source: 'roads', paint: { 'line-color': '#faf8ef', 'line-width': 2 } });
  map.addLayer({ id: 'rails', type: 'line', source: 'railways', paint: { 'line-color': '#786857', 'line-width': 2, 'line-dasharray': [2, 2] } });
  map.addLayer({ id: 'restrictions', type: 'fill', source: 'exclusions', paint: { 'fill-color': '#a27466', 'fill-opacity': .34 } });
  map.addLayer({ id: 'boundary-line', type: 'line', source: 'boundary', paint: { 'line-color': '#245746', 'line-width': 2.2 } });
  map.addLayer({ id: 'block-fill', type: 'fill', source: 'blocks', paint: { 'fill-color': '#e2c99d', 'fill-opacity': .11 } });
  map.addLayer({ id: 'block-line', type: 'line', source: 'blocks', paint: { 'line-color': '#566c60', 'line-width': 1.2 } });
  map.addLayer({ id: 'selected-block', type: 'line', source: 'blocks', filter: ['==', ['id'], ''],
    paint: { 'line-color': '#ebac46', 'line-width': 3 } });
  map.addLayer({ id: 'transit-site', type: 'fill', source: 'transit', paint: { 'fill-color': '#64809a', 'fill-opacity': .24 } });
  map.addLayer({ id: 'transit-outline', type: 'line', source: 'transit', paint: { 'line-color': '#506c88', 'line-width': 2.1 } });
  map.addLayer({ id: 'facilities-points', type: 'circle', source: 'facilities',
    paint: { 'circle-color': '#506c88', 'circle-radius': 3.5, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1 } });
  map.addLayer({ id: 'existing-massing', type: 'fill-extrusion', source: 'buildings', minzoom: 13,
    paint: { 'fill-extrusion-height': ['to-number', ['coalesce', ['get', 'height_m'], 4], 4], 'fill-extrusion-color': '#c3bcae' } });
  map.addLayer({ id: 'proposed-massing', type: 'fill-extrusion', source: 'construction',
    paint: { 'fill-extrusion-height': ['to-number', ['coalesce', ['feature-state', 'height'], .3], .3],
      'fill-extrusion-color': '#569681' } });
  map.addLayer({ id: 'moves-line', type: 'line', source: 'moves',
    paint: { 'line-color': ['match', ['get', 'type'], 'return', '#357963', '#3c637f'],
      'line-width': ['interpolate', ['linear'], ['get', 'households'], 0, 2, 150, 6], 'line-dasharray': [2, 1] } });
  map.addLayer({ id: 'draft-fill', type: 'fill', source: 'draft', paint: { 'fill-color': '#478770', 'fill-opacity': .23 } });
  map.addLayer({ id: 'draft-line', type: 'line', source: 'draft', paint: { 'line-color': '#23644f', 'line-width': 2 } });
  map.addLayer({ id: 'draft-points', type: 'circle', source: 'vertices',
    paint: { 'circle-color': '#fff', 'circle-radius': 6, 'circle-stroke-color': '#245b48', 'circle-stroke-width': 2 } });
  map.setLight({ anchor: 'map', color: '#fcf7ee', intensity: .58, position: [1.3, 228, 37] });
}

function assign(map: MapInstance, name: string, data: FeatureCollection) {
  map.getSource<GeoJSONSource>(name)?.setData(data);
}

function areaBounds(boundary: Boundary) {
  const rows = boundary.type === 'Polygon' ? boundary.coordinates.flat() : boundary.coordinates.flat(2);
  return [[Math.min(...rows.map(point => point[0])), Math.min(...rows.map(point => point[1]))],
    [Math.max(...rows.map(point => point[0])), Math.max(...rows.map(point => point[1]))]] as [Point, Point];
}

function anchor(boundary: Boundary): Point {
  const extent = areaBounds(boundary);
  return [(extent[0][0] + extent[1][0]) / 2, (extent[0][1] + extent[1][1]) / 2];
}

type Volume = { id: string; start: number; finish: number; height_m: number };

function fillScene(map: MapInstance, plan: Plan | null, prepared: Project['prepared']) {
  const features: Feature[] = [];
  const volumes: Volume[] = [];
  function add(id: string, config: string, start: number, finish: number, transit = false) {
    (prepared?.envelopes[`${id}/${config}`] ?? []).forEach((record, index) => {
      const key = `${id}-${index}`;
      const properties = { id: key, start, finish, transit, height_m: record.height_m };
      features.push(feature(record.geometry, properties, key));
      volumes.push(properties);
    });
  }
  if (plan && prepared) {
    for (const row of plan.schedule.blocks) add(row.id, row.configuration, row.start, row.finish);
    const site = plan.schedule.facility;
    add(site.id, site.configuration, site.start, site.finish, true);
  }
  assign(map, 'construction', collection(features));
  return volumes;
}

function writePhase(map: MapInstance, p: Props, volumes: Volume[], previous: number, milliseconds: number) {
  const period = p.before ? -1 : p.period;
  const plan = p.plan;
  const prepared = p.project?.prepared;
  if (!plan || !prepared || period < 0) {
    map.setFilter('existing-massing', null);
    map.setFilter('proposed-massing', ['<', ['get', 'start'], 0]);
    assign(map, 'moves', collection());
    return;
  }
  const state = plan.verification.periods[period];
  const cleared = plan.schedule.blocks.filter(row => row.start <= period);
  map.setFilter('existing-massing', ['!', ['in', ['get', 'owner'], ['literal', cleared.map(row => row.id)]]]);
  const site = plan.schedule.facility;
  map.setFilter('proposed-massing', ['all', ['<=', ['get', 'start'], period],
    ['any', ['!', ['boolean', ['get', 'transit'], false]], state.facility_state !== 'decommission']]);
  map.setPaintProperty('proposed-massing', 'fill-extrusion-color', [
    'case', ['<', period, ['get', 'finish']], '#cb9450',
    ['boolean', ['get', 'transit'], false], '#5b7e9d', '#569681',
  ]);
  const location = prepared.sites.find(row => row.id === site.id);
  const links: Feature[] = [];
  if (location) {
    const facility = anchor(location.geometry);
    for (const [key, items] of [['move', state.relocations], ['return', state.returns]] as const) {
      for (const record of items) {
        const source = p.project?.assets?.blocks.features.find(row => row.id === record.block_id);
        if (!source) continue;
        const house = anchor(source.geometry);
        links.push(feature({ type: 'LineString', coordinates: key === 'move' ? [house, facility] : [facility, house] },
          { type: key, households: total(record.households) }));
      }
    }
  }
  assign(map, 'moves', collection(links));
  function height(volume: Volume, t: number) {
    return t < volume.start ? .3 :
      Math.max(.3, volume.height_m * Math.min(1, .12 + .88 * (t - volume.start) / Math.max(1, volume.finish - volume.start)));
  }
  const changes = volumes.map(volume => ({ id: volume.id, from: height(volume, previous), to: height(volume, period) }));
  for (const change of changes) {
    map.setFeatureState({ source: 'construction', id: change.id }, { height: milliseconds ? change.from : change.to });
  }
  const animated = changes.filter(change => change.from !== change.to);
  if (!milliseconds || !animated.length) return;
  let frame = 0;
  const began = performance.now();
  function ease(now: number) {
    const fraction = Math.min(1, (now - began) / milliseconds);
    const eased = fraction * fraction * (3 - 2 * fraction);
    for (const change of animated) {
      map.setFeatureState({ source: 'construction', id: change.id }, { height: change.from + eased * (change.to - change.from) });
    }
    if (fraction < 1) frame = requestAnimationFrame(ease);
  }
  frame = requestAnimationFrame(ease);
  return () => cancelAnimationFrame(frame);
}

function duration(ms: number) {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : ms;
}

export function ProjectMap(props: Props) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapInstance>();
  const volumes = useRef<Volume[]>([]);
  const previousPeriod = useRef(-1);
  const profileOutput = useRef<HTMLOutputElement>(null);
  const profiler = useRef<ReturnType<typeof startSceneProfile>>();
  const latest = useRef(props);
  latest.current = props;
  const [ready, setReady] = useState(false);
  const [imagery, setImagery] = useState(false);
  const [oblique, setOblique] = useState(false);
  const [warning, setWarning] = useState('');
  const assets = props.project?.assets;

  useEffect(() => {
    if (!container.current) return;
    let map: MapInstance;
    try {
      map = new MapLibreMap({
        container: container.current, center: initialCenter, zoom: 15.4, maxPitch: 62,
        style: { version: 8, sources: { reference: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
          tileSize: 256, maxzoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>' } },
        layers: [{ id: 'ground', type: 'background', paint: { 'background-color': '#e8e7df' } },
          { id: 'reference', type: 'raster', source: 'reference', paint: { 'raster-saturation': -.67, 'raster-opacity': .80 } }] },
      });
    } catch {
      setWarning('WebGL is unavailable. Coordinate and GeoJSON entry still work.');
      return;
    }
    mapRef.current = map;
    if (profileOutput.current) profiler.current = startSceneProfile(map, profileOutput.current);
    map.addControl(new NavigationControl({ visualizePitch: true }), 'top-right');
    map.addControl(new ScaleControl({ unit: 'metric' }), 'bottom-left');
    const resize = new ResizeObserver(() => map.resize());
    resize.observe(container.current);
    const referenceRequest = new AbortController();
    map.on('load', () => {
      addLayers(map);
      setReady(true);
      void fetchSatelliteMetadata(SPATIAL_ASSET_PATHS.satelliteMetadata, referenceRequest.signal).then(result => {
        if (referenceRequest.signal.aborted || result.status !== 'loaded') return;
        map.addSource('bundled-reference', { type: 'image', url: result.imageUrl, coordinates: result.metadata.coordinates });
        map.addLayer({ id: 'bundled-reference', type: 'raster', source: 'bundled-reference',
          layout: { visibility: latest.current.project?.assets ? 'none' : 'visible' },
          paint: { 'raster-saturation': -.55, 'raster-opacity': .74 } }, 'study-area');
      });
    });
    map.on('webglcontextlost', () => setWarning('The graphics context was interrupted.'));
    map.on('webglcontextrestored', () => setWarning(''));
    let dragged = false;
    map.on('mousedown', 'draft-points', event => {
      if (!latest.current.drawing || !event.features?.length) return;
      event.preventDefault();
      map.dragPan.disable();
      const index = Number(event.features[0].properties.index);
      const start = event.point;
      const update = (move: typeof event) => {
        if (move.point.dist(start) < 3) return;
        dragged = true;
        const points = latest.current.draft.map((point, at): Point => at === index ? [move.lngLat.lng, move.lngLat.lat] : point);
        assign(map, 'vertices', collection(points.map((point, at) => feature({ type: 'Point', coordinates: point }, { index: at }))));
      };
      map.on('mousemove', update);
      map.once('mouseup', finish => {
        map.off('mousemove', update);
        map.dragPan.enable();
        if (dragged) latest.current.onMove(index, [finish.lngLat.lng, finish.lngLat.lat]);
      });
    });
    map.on('click', event => {
      if (dragged) { dragged = false; return; }
      if (latest.current.drawing) {
        if (!event.originalEvent.shiftKey) latest.current.onPoint([event.lngLat.lng, event.lngLat.lat]);
        return;
      }
      if (!map.getLayer('block-fill')) return;
      const hit = map.queryRenderedFeatures(event.point, { layers: ['block-fill', 'transit-site'] })[0];
      if (hit?.id) latest.current.onSelect(String(hit.id));
    });
    return () => { referenceRequest.abort(); resize.disconnect(); profiler.current?.dispose(); map.remove(); mapRef.current = undefined; };
  }, []);
  useEffect(() => {
    if (!ready || !mapRef.current || !props.center) return;
    mapRef.current.easeTo({ center: props.center, zoom: 15.8, duration: duration(400) });
  }, [props.center, ready]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map?.getSource('boundary')) return;
    assign(map, 'boundary', collection(props.boundary ? [feature(props.boundary)] : []));
  }, [props.boundary, ready]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map?.getSource('draft')) return;
    const current = polygon(props.draft);
    const line: Geometry | null = current ?? (props.draft.length === 2 ? { type: 'LineString', coordinates: props.draft } : null);
    assign(map, 'draft', collection(line ? [feature(line)] : []));
    assign(map, 'vertices', collection(props.draft.map((point, i) => feature({ type: 'Point', coordinates: point }, { index: i }))));
    map.getCanvas().style.cursor = props.drawing ? 'crosshair' : '';
  }, [props.draft, props.drawing, ready]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map?.getSource('blocks')) return;
    assign(map, 'blocks', assets?.blocks ?? collection());
    const owners = new Map(assets?.blocks.features.flatMap(row => row.properties.building_ids.map(id => [id, String(row.id)] as const)));
    for (const name of ['roads', 'railways', 'facilities']) assign(map, name, assets?.layers[name] ?? collection());
    assign(map, 'exclusions', assets?.layers.restrictions ?? collection());
    assign(map, 'buildings', collection((assets?.layers.buildings.features ?? []).map(row => ({
      ...row, properties: { ...row.properties, owner: owners.get(String(row.id)) ?? '' },
    }))));
    map.setLayoutProperty('reference', 'visibility', assets ? 'none' : 'visible');
    if (map.getLayer('bundled-reference')) map.setLayoutProperty('bundled-reference', 'visibility', assets ? 'none' : 'visible');
    if (map.getLayer('satellite-crop')) map.removeLayer('satellite-crop');
    if (map.getSource('satellite-crop')) map.removeSource('satellite-crop');
    if (assets?.satellite) {
      map.addSource('satellite-crop', { type: 'image', url: assets.satellite.url, coordinates: assets.satellite.coordinates });
      map.addLayer({ id: 'satellite-crop', type: 'raster', source: 'satellite-crop',
        layout: { visibility: 'none' }, paint: { 'raster-saturation': -.16, 'raster-opacity': .92 } }, 'study-area');
    }
    if (props.project?.boundary) map.fitBounds(areaBounds(props.project.boundary), { padding: 45, maxZoom: 18, duration: duration(400) });
  }, [assets, ready, props.project?.boundary]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map?.getSource('transit')) return;
    assign(map, 'transit', collection(props.candidates.map((row, index) => feature(row.geometry, {}, `T${String(index + 1).padStart(2, '0')}`))));
    map.setFilter('selected-block', ['==', ['id'], props.selected]);
  }, [props.candidates, props.selected, ready]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map?.getSource('construction')) return;
    previousPeriod.current = -1;
    volumes.current = fillScene(map, props.plan, props.project?.prepared);
  }, [props.plan, props.project?.prepared, ready]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map?.getLayer('proposed-massing')) return;
    const current = !props.plan || props.before ? -1 : props.period;
    const previous = previousPeriod.current;
    const milliseconds = current >= 0 && current === previous + 1 ? duration(650 / props.speed) : 0;
    previousPeriod.current = current;
    const stop = writePhase(map, latest.current, volumes.current, previous, milliseconds);
    if (current >= 0 && current !== previous) profiler.current?.periodChange(!!stop, milliseconds);
    return stop;
  }, [props.plan, props.period, props.before, props.speed, ready, assets]);
  useEffect(() => {
    const map = mapRef.current;
    if (map?.getLayer('satellite-crop')) map.setLayoutProperty('satellite-crop', 'visibility', imagery ? 'visible' : 'none');
  }, [imagery, assets, ready]);

  function fit(pitch = oblique ? 50 : 0, bearing?: number) {
    if (!mapRef.current || !props.boundary) return;
    const extent = areaBounds(props.boundary);
    if (props.candidates.length) {
      const site = areaBounds(props.candidates[0].geometry);
      extent[0] = [Math.min(extent[0][0], site[0][0]), Math.min(extent[0][1], site[0][1])];
      extent[1] = [Math.max(extent[1][0], site[1][0]), Math.max(extent[1][1], site[1][1])];
    }
    mapRef.current.fitBounds(extent, { padding: 53, maxZoom: 18.5, pitch, bearing, duration: duration(450) });
  }
  useEffect(() => {
    if (ready && props.comparisonLabel) {
      setOblique(true);
      fit(50, -17);
    }
  }, [ready, props.comparisonLabel]);

  return <section className="p2-map" aria-label={props.comparisonLabel ? `${props.comparisonLabel} project map` : 'Project map'}>
    <div ref={container} className="p2-canvas" />
    {profileEnabled() && props.comparisonLabel !== 'Existing' && <output hidden ref={profileOutput} data-testid="project-map-performance" />}
    <div className="p2-map-tools">
      <button type="button" disabled={!ready || !props.boundary} onClick={() => fit()}>Fit study area</button>
      <button type="button" aria-pressed={oblique} disabled={!ready || !assets} onClick={() => {
        mapRef.current?.easeTo({ pitch: oblique ? 0 : 50, bearing: oblique ? 0 : -17, duration: duration(560) });
        setOblique(!oblique);
      }}>3D massing</button>
      <button type="button" disabled={!assets?.satellite} aria-pressed={imagery} onClick={() => setImagery(!imagery)}>Satellite</button>
    </div>
    {props.comparisonLabel && <span className="p2-map-mode">{props.comparisonLabel}</span>}
    {warning && <div className="p2-map-warning" role="status">{warning}</div>}
    <div className="p2-map-key">{props.drawing ? 'Click to add a point · drag a point to edit' :
      assets ? 'Study boundary · transit site · conceptual massing' : 'Select a neighbourhood to start'}</div>
    <div className="p2-map-attribution"><a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>
      {!assets && ' · Modified Copernicus Sentinel data 2026'}
      {assets?.provenance.records.some(row => String(row.source).includes('Google')) && ' · Google Open Buildings V3'}
      {imagery && assets?.satellite && ` · ${assets.satellite.attribution}`}</div>
  </section>;
}
