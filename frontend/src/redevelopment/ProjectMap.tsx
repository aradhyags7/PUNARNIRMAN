import { useEffect, useRef, useState } from 'react';
import { Map as MapLibreMap, NavigationControl, ScaleControl, setWorkerUrl,
  type ExpressionSpecification, type FilterSpecification, type GeoJSONSource, type Map as MapInstance } from 'maplibre-gl';
import mapWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import type { Feature, FeatureCollection, Geometry } from 'geojson';
import { total, type Boundary, type Candidate, type Plan, type Point, type Project } from './contracts';
import { profileEnabled, startSceneProfile } from '../workspace/sceneProfile';
import { fetchSatelliteMetadata, SPATIAL_ASSET_PATHS } from '../components/spatial/spatialData';
import { architecturalGeometry, previewOptions, roofDepth } from './modelGeometry';

setWorkerUrl(mapWorkerUrl);
const initialCenter: Point = [72.8549, 19.0385];
const hidden: FilterSpecification = ['<', ['get', 'start'], 0];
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
  existingPreview?: FeatureCollection<Boundary> | null;
  draft: Point[];
  candidates: Candidate[];
  drawing: 'boundary' | 'site' | null;
  center: Point | null;
  plan: Plan | null;
  period: number;
  speed: number;
  before: boolean;
  preview?: boolean;
  onPreview?: (show: boolean) => void;
  comparisonLabel?: 'Existing' | 'Proposed';
  selected: string;
  onPoint: (point: Point) => void;
  onMove: (index: number, point: Point) => void;
  onSelect: (identifier: string) => void;
}

function addLayers(map: MapInstance) {
  for (const name of ['boundary', 'blocks', 'buildings', 'roads', 'railways', 'exclusions', 'facilities', 'transit', 'search-area',
    'construction', 'finishes', 'windows', 'moves', 'draft', 'vertices']) {
    map.addSource(name, { type: 'geojson', data: collection(), ...(name === 'buildings' ? { buffer: 32 } : {}),
      ...(name === 'construction' ? { promoteId: 'id' } : {}) });
  }
  map.addLayer({ id: 'study-area', type: 'fill', source: 'boundary', paint: { 'fill-color': '#a9c2a8', 'fill-opacity': .25 } });
  map.addLayer({ id: 'road-casing', type: 'line', source: 'roads', paint: { 'line-color': '#d7d7cd',
    'line-width': ['interpolate', ['linear'], ['zoom'], 13, .8, 18, 5, 21, 18] } });
  map.addLayer({ id: 'roads-line', type: 'line', source: 'roads', paint: { 'line-color': '#fcfaf4',
    'line-width': ['interpolate', ['linear'], ['zoom'], 13, .5, 18, 3.5, 21, 16] } });
  map.addLayer({ id: 'rails', type: 'line', source: 'railways', paint: { 'line-color': '#8c786a', 'line-width': 1.5, 'line-dasharray': [2, 2] } });
  map.addLayer({ id: 'restrictions', type: 'fill', source: 'exclusions', paint: { 'fill-color': '#a27466', 'fill-opacity': .34 } });
  map.addLayer({ id: 'boundary-line', type: 'line', source: 'boundary', paint: { 'line-color': '#245746', 'line-width': 2.2 } });
  map.addLayer({ id: 'block-fill', type: 'fill', source: 'blocks', paint: { 'fill-color': '#f2eee1', 'fill-opacity': .19 } });
  map.addLayer({ id: 'block-line', type: 'line', source: 'blocks', paint: { 'line-color': '#49695e', 'line-opacity': .8, 'line-width': 1.3 } });
  map.addLayer({ id: 'selected-block', type: 'line', source: 'blocks', filter: ['==', ['get', 'block'], ''],
    paint: { 'line-color': '#ebac46', 'line-width': 3 } });
  map.addLayer({ id: 'transit-site', type: 'fill', source: 'transit', paint: { 'fill-color': '#64809a', 'fill-opacity': .24 } });
  map.addLayer({ id: 'transit-outline', type: 'line', source: 'transit', filter: ['==', ['get', 'site'], ''],
    paint: { 'line-color': '#285c83', 'line-width': 3.2 } });
  map.addLayer({ id: 'search-outline', type: 'line', source: 'search-area', paint: { 'line-color': '#58788f',
    'line-width': 1.9, 'line-dasharray': [3, 2] } });
  map.addLayer({ id: 'facilities-points', type: 'circle', source: 'facilities',
    paint: { 'circle-color': '#506c88', 'circle-radius': 3.5, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1 } });
  map.addLayer({ id: 'existing-massing', type: 'fill-extrusion', source: 'buildings', minzoom: 13,
    paint: { 'fill-extrusion-base': ['to-number', ['coalesce', ['get', 'min_height_m'], 0], 0],
      'fill-extrusion-height': ['to-number', ['coalesce', ['get', 'height_m'], 4], 4], 'fill-extrusion-color': ['case',
      ['get', 'inStudy'], ['step', ['get', 'area'], '#eee0ca', 28, '#d9c9ae', 80, '#cdbca1'],
      ['step', ['get', 'area'], '#dedfd7', 75, '#d2d5cc', 300, '#c2c5bb']], 'fill-extrusion-vertical-gradient': true } });
  map.addLayer({ id: 'proposed-pads', type: 'fill', source: 'finishes',
    paint: { 'fill-color': '#caab79', 'fill-opacity': .35 } });
  const height: ExpressionSpecification = ['to-number', ['coalesce', ['feature-state', 'height'], .3], .3];
  map.addLayer({ id: 'proposed-base', type: 'fill-extrusion', source: 'construction', paint: {
    'fill-extrusion-height': ['min', 1.15, height], 'fill-extrusion-color': '#707f76',
  } });
  map.addLayer({ id: 'proposed-massing', type: 'fill-extrusion', source: 'construction',
    paint: { 'fill-extrusion-base': ['min', 1.15, height], 'fill-extrusion-height': height,
      'fill-extrusion-color': '#a8c6b7', 'fill-extrusion-vertical-gradient': true } });
  map.addLayer({ id: 'proposed-roof', type: 'fill-extrusion', source: 'finishes', paint: {
    'fill-extrusion-base': ['-', ['get', 'height_m'], roofDepth], 'fill-extrusion-height': ['get', 'height_m'],
    'fill-extrusion-color': ['case', ['get', 'transit'], '#d9e3eb', '#eef0dd'],
  } });
  map.addLayer({ id: 'proposed-windows', type: 'fill-extrusion', source: 'windows', minzoom: 16.8, paint: {
    'fill-extrusion-base': ['get', 'base'], 'fill-extrusion-height': ['get', 'height'],
    'fill-extrusion-color': ['case', ['get', 'transit'], '#46657a', '#557e76'], 'fill-extrusion-vertical-gradient': false,
  } });
  map.addLayer({ id: 'moves-line', type: 'line', source: 'moves',
    paint: { 'line-color': ['match', ['get', 'type'], 'return', '#357963', '#3c637f'],
      'line-width': ['interpolate', ['linear'], ['get', 'households'], 0, 2, 150, 6], 'line-dasharray': [2, 1] } });
  const draftColor: ExpressionSpecification = ['case', ['==', ['get', 'kind'], 'site'], '#27628c', '#23644f'];
  map.addLayer({ id: 'draft-fill', type: 'fill', source: 'draft', paint: { 'fill-color': draftColor, 'fill-opacity': .30 } });
  map.addLayer({ id: 'draft-line', type: 'line', source: 'draft', paint: { 'line-color': draftColor, 'line-width': 2.6 } });
  map.addLayer({ id: 'draft-points', type: 'circle', source: 'vertices',
    paint: { 'circle-color': '#fff', 'circle-radius': 6, 'circle-stroke-color': draftColor, 'circle-stroke-width': 2 } });
  map.setLight({ anchor: 'map', color: '#fffaf0', intensity: .66, position: [1.4, 236, 42] });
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

function fillScene(map: MapInstance, plan: Plan | null, prepared: Project['prepared'], preview: boolean, selected: string) {
  const features: Feature[] = [];
  const finishes: Feature[] = [];
  const windows: Feature[] = [];
  const volumes: Volume[] = [];
  function add(id: string, config: string, start: number, finish: number, transit = false) {
    (prepared?.envelopes[`${id}/${config}`] ?? []).forEach((record, index) => {
      const key = `${id}-${index}`;
      const properties = { id: key, start, finish, transit, height_m: record.height_m };
      const { body, facade } = architecturalGeometry(record.geometry, record.height_m);
      features.push(feature(body, properties, key));
      finishes.push(feature(record.geometry, properties));
      for (const strip of facade) windows.push(feature(strip.geometry, { ...properties, base: strip.base, height: strip.height }));
      volumes.push(properties);
    });
  }
  if (plan && prepared) {
    for (const row of plan.schedule.blocks) add(row.id, row.configuration, row.start, row.finish);
    const site = plan.schedule.facility;
    add(site.id, site.configuration, site.start, site.finish, true);
  } else if (prepared && preview) {
    for (const row of previewOptions(prepared, selected)) add(row.id, row.configuration, 0, 0, row.transit);
  }
  assign(map, 'construction', collection(features));
  assign(map, 'finishes', collection(finishes));
  assign(map, 'windows', collection(windows));
  return volumes;
}

function writePhase(map: MapInstance, p: Props, volumes: Volume[], previous: number, milliseconds: number) {
  const period = p.before ? -1 : p.plan ? p.period : 0;
  const plan = p.plan;
  const prepared = p.project?.prepared;
  if ((!plan && !p.preview) || !prepared || period < 0) {
    map.setFilter('existing-massing', null);
    for (const id of ['proposed-pads', 'proposed-base', 'proposed-massing', 'proposed-roof', 'proposed-windows']) {
      map.setFilter(id, hidden);
    }
    map.setPaintProperty('block-fill', 'fill-color', '#f2eee1');
    assign(map, 'moves', collection());
    return;
  }
  const state = plan?.verification.periods[period];
  const cleared = plan ? plan.schedule.blocks.filter(row => row.start <= period).map(row => row.id) :
    previewOptions(prepared, p.selected).filter(row => !row.transit).map(row => row.id);
  map.setFilter('existing-massing', ['!', ['in', ['get', 'owner'], ['literal', cleared]]]);
  map.setPaintProperty('block-fill', 'fill-color', ['case',
    ['in', ['get', 'block'], ['literal', state?.active_blocks ?? []]], '#d8a565',
    ['in', ['get', 'block'], ['literal', state?.completed_blocks ?? cleared]], '#96b69c', '#f2eee1']);
  const active: FilterSpecification = ['all', ['<=', ['get', 'start'], period],
    ['any', ['!', ['boolean', ['get', 'transit'], false]], state?.facility_state !== 'decommission']];
  for (const id of ['proposed-pads', 'proposed-base', 'proposed-massing']) map.setFilter(id, active);
  for (const id of ['proposed-roof', 'proposed-windows']) map.setFilter(id, ['all', active, ['<=', ['get', 'finish'], period]]);
  map.setPaintProperty('proposed-massing', 'fill-extrusion-color', [
    'case', ['<', period, ['get', 'finish']], '#c79e62',
    ['boolean', ['get', 'transit'], false], '#9db6c8', '#abc9b6',
  ]);
  const location = prepared.sites.find(row => row.id === plan?.schedule.facility.id);
  const links: Feature[] = [];
  if (location && state) {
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
      t >= volume.finish ? volume.height_m - roofDepth :
      Math.max(.3, volume.height_m * (.12 + .88 * (t - volume.start) / (volume.finish - volume.start)));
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
  const [referenceRaster, setReferenceRaster] = useState<{ attribution: string; bounds: [Point, Point] }>();
  const [oblique, setOblique] = useState(false);
  const [warning, setWarning] = useState('');
  const assets = props.project?.assets;
  const buildings = assets?.layers.buildings ?? props.existingPreview;
  const tileFallback = assets?.provenance.records.some(row => row.schema === 'OpenMapTiles');
  const hasModel = Boolean(assets || buildings?.features.length);
  const satelliteAttribution = assets?.satellite?.attribution ?? (!props.project ? referenceRaster?.attribution : undefined);
  const satelliteVisible = imagery && !!satelliteAttribution;
  const focusGeometry = props.selected.startsWith('T') ? props.candidates[Number(props.selected.slice(1)) - 1]?.geometry :
    assets?.blocks.features.find(row => row.id === props.selected)?.geometry;

  useEffect(() => {
    if (!container.current) return;
    let map: MapInstance;
    try {
      map = new MapLibreMap({
        container: container.current, center: initialCenter, zoom: 15.4, maxPitch: 62,
        style: { version: 8, sources: {}, layers: [{ id: 'ground', type: 'background', paint: {
          'background-color': '#e9ebe3',
        } }] },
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
      map.addSource('reference', { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
        tileSize: 256, maxzoom: 19 });
      map.addLayer({ id: 'reference', type: 'raster', source: 'reference',
        paint: { 'raster-saturation': -.66 } }, 'study-area');
      setReady(true);
      void fetchSatelliteMetadata(SPATIAL_ASSET_PATHS.satelliteMetadata, referenceRequest.signal).then(result => {
        if (referenceRequest.signal.aborted || result.status !== 'loaded') return;
        map.addSource('bundled-reference', { type: 'image', url: result.imageUrl, coordinates: result.metadata.coordinates });
        map.addLayer({ id: 'bundled-reference', type: 'raster', source: 'bundled-reference',
          layout: { visibility: 'none' } }, 'study-area');
        const [northWest, , southEast] = result.metadata.coordinates;
        setReferenceRaster({ attribution: result.metadata.attribution ?? 'Modified Copernicus Sentinel data 2026',
          bounds: [[northWest[0], southEast[1]], [southEast[0], northWest[1]]] });
      });
    });
    map.on('webglcontextlost', () => setWarning('The graphics context was interrupted.'));
    map.on('webglcontextrestored', () => setWarning(''));
    let handledVertex = false;
    map.on('mousedown', () => { handledVertex = false; });
    map.on('mousedown', 'draft-points', event => {
      if (!latest.current.drawing || !event.features?.length) return;
      event.preventDefault();
      map.dragPan.disable();
      handledVertex = true;
      let dragged = false;
      const index = Number(event.features[0].properties.index);
      const start = event.point;
      const update = (move: typeof event) => {
        if (move.point.dist(start) < 3) return;
        dragged = true;
        const points = latest.current.draft.map((point, at): Point => at === index ? [move.lngLat.lng, move.lngLat.lat] : point);
        assign(map, 'vertices', collection(points.map((point, at) => feature({ type: 'Point', coordinates: point },
          { index: at, kind: latest.current.drawing }))));
      };
      map.on('mousemove', update);
      map.once('mouseup', finish => {
        map.off('mousemove', update);
        map.dragPan.enable();
        if (dragged) latest.current.onMove(index, [finish.lngLat.lng, finish.lngLat.lat]);
      });
    });
    map.on('click', event => {
      if (handledVertex) return;
      if (latest.current.drawing) {
        if (!event.originalEvent.shiftKey) latest.current.onPoint([event.lngLat.lng, event.lngLat.lat]);
        return;
      }
      if (!map.getLayer('block-fill')) return;
      const hit = map.queryRenderedFeatures(event.point, { layers: ['block-fill', 'transit-site'] })[0];
      const id = hit?.properties.site || hit?.properties.block;
      if (id) latest.current.onSelect(String(id));
    });
    return () => { referenceRequest.abort(); resize.disconnect(); profiler.current?.dispose(); map.remove(); mapRef.current = undefined; };
  }, []);
  useEffect(() => {
    if (!ready || !mapRef.current || !props.center) return;
    setImagery(false);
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
    assign(map, 'draft', collection(line ? [feature(line, { kind: props.drawing })] : []));
    assign(map, 'vertices', collection(props.draft.map((point, i) => feature({ type: 'Point', coordinates: point },
      { index: i, kind: props.drawing }))));
    assign(map, 'search-area', collection(props.drawing === 'site' && assets?.coverage ? [feature(assets.coverage)] : []));
    map.getCanvas().style.cursor = props.drawing ? 'crosshair' : '';
  }, [props.draft, props.drawing, assets?.coverage, ready]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map?.getSource('blocks')) return;
    assign(map, 'blocks', collection((assets?.blocks.features ?? []).map(row => ({ ...row,
      properties: { ...row.properties, block: String(row.id) },
    }))));
    const owners = new Map(assets?.blocks.features.flatMap(row => row.properties.building_ids.map(id => [id, String(row.id)] as const)));
    const studyIds = new Set(assets?.layers.study_buildings?.features.map(row => String(row.id)));
    for (const name of ['roads', 'railways', 'facilities']) assign(map, name, assets?.layers[name] ?? collection());
    assign(map, 'exclusions', assets?.layers.restrictions ?? collection());
    assign(map, 'buildings', collection((buildings?.features ?? []).filter(row => row.properties?.hide_3d !== true).map(row => ({ ...row, properties: {
      ...row.properties, owner: owners.get(String(row.id)) ?? '', inStudy: !assets || studyIds.has(String(row.id)),
      area: Number(row.properties?.area_m2 ?? row.properties?.clipped_area_m2 ?? 0),
    } }))));
    if (map.getLayer('satellite-crop')) map.removeLayer('satellite-crop');
    if (map.getSource('satellite-crop')) map.removeSource('satellite-crop');
    if (assets?.satellite) {
      map.addSource('satellite-crop', { type: 'image', url: assets.satellite.url, coordinates: assets.satellite.coordinates });
      map.addLayer({ id: 'satellite-crop', type: 'raster', source: 'satellite-crop',
        layout: { visibility: 'none' } }, 'study-area');
    }
  }, [assets, buildings, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map?.getSource('transit')) return;
    assign(map, 'transit', collection(props.candidates.map((row, index) => {
      const site = `T${String(index + 1).padStart(2, '0')}`;
      return feature(row.geometry, { site }, site);
    })));
    map.setFilter('selected-block', ['==', ['get', 'block'], props.selected]);
    map.setFilter('transit-outline', ['==', ['get', 'site'], props.selected]);
  }, [props.candidates, props.selected, ready]);
  const previewSite = !props.plan && props.preview && props.selected.startsWith('T') ? props.selected : '';
  useEffect(() => {
    const map = mapRef.current;
    if (!map?.getSource('construction')) return;
    previousPeriod.current = -1;
    volumes.current = fillScene(map, props.plan, props.project?.prepared, !!props.preview, previewSite);
  }, [props.plan, props.project?.prepared, props.preview, previewSite, ready]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map?.getLayer('proposed-massing')) return;
    const current = props.before ? -1 : props.plan ? props.period : props.preview ? 0 : -1;
    const previous = previousPeriod.current;
    const milliseconds = current >= 0 && current === previous + 1 ? duration(650 / props.speed) : 0;
    previousPeriod.current = current;
    const stop = writePhase(map, latest.current, volumes.current, previous, milliseconds);
    if (current >= 0 && current !== previous) profiler.current?.periodChange(!!stop, milliseconds);
    return stop;
  }, [props.plan, props.period, props.before, props.speed, props.preview, props.project?.prepared, previewSite, ready, assets]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map?.getLayer('reference')) return;
    map.setLayoutProperty('reference', 'visibility', (!hasModel || !!props.drawing || tileFallback) && !satelliteVisible ? 'visible' : 'none');
    if (map.getLayer('satellite-crop')) map.setLayoutProperty('satellite-crop', 'visibility', satelliteVisible ? 'visible' : 'none');
    if (map.getLayer('bundled-reference')) map.setLayoutProperty('bundled-reference', 'visibility',
      satelliteVisible && !props.project ? 'visible' : 'none');
  }, [satelliteVisible, assets, props.project, props.drawing, hasModel, tileFallback, referenceRaster, ready]);

  useEffect(() => { setImagery(false); }, [props.project?.id]);

  function fit(pitch = oblique ? 50 : 0, bearing?: number) {
    const boundary = (props.drawing && polygon(props.draft)) || props.boundary;
    if (!mapRef.current || !boundary) return;
    const extent = areaBounds(boundary);
    const siteId = props.plan?.schedule.facility.id ?? props.selected;
    const choice = props.candidates.find((_, index) => `T${String(index + 1).padStart(2, '0')}` === siteId) ?? props.candidates[0];
    if (choice && !props.drawing) {
      const site = areaBounds(choice.geometry);
      extent[0] = [Math.min(extent[0][0], site[0][0]), Math.min(extent[0][1], site[0][1])];
      extent[1] = [Math.max(extent[1][0], site[1][0]), Math.max(extent[1][1], site[1][1])];
    }
    mapRef.current.resize();
    mapRef.current.fitBounds(extent, { padding: 57, maxZoom: 18.8, pitch, bearing, duration: duration(490) });
  }
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    if (props.drawing) {
      setOblique(false);
      setImagery(false);
      if (props.drawing === 'site' && props.boundary) {
        map.fitBounds(areaBounds(props.boundary), { padding: 115, maxZoom: 17.6, pitch: 0, bearing: 0, duration: duration(400) });
      } else {
        map.easeTo({ pitch: 0, bearing: 0, duration: duration(350) });
      }
      return;
    }
    if (props.boundary) {
      setOblique(hasModel);
      fit(hasModel ? 55 : 0, hasModel ? -26 : 0);
    }
  }, [ready, props.boundary, props.comparisonLabel, props.drawing, props.plan?.id, hasModel]);

  return <section className="p2-map" aria-label={props.comparisonLabel ? `${props.comparisonLabel} project map` : 'Project map'}>
    <div ref={container} className="p2-canvas" />
    {profileEnabled() && props.comparisonLabel !== 'Existing' && <output hidden ref={profileOutput} data-testid="project-map-performance" />}
    <div className="p2-map-tools">
      {(props.boundary || (props.drawing && props.draft.length >= 3)) &&
        <button type="button" disabled={!ready} onClick={() => fit()}>Fit study area</button>}
      {focusGeometry && !props.drawing && <button type="button" onClick={() => {
        mapRef.current?.fitBounds(areaBounds(focusGeometry), { padding: 100, maxZoom: 19.6,
          pitch: oblique ? 55 : 0, bearing: oblique ? -26 : 0, duration: duration(480) });
      }}>Focus {props.selected}</button>}
      {hasModel && !props.drawing && <button type="button" aria-pressed={oblique} disabled={!ready} onClick={() => {
        fit(oblique ? 0 : 55, oblique ? 0 : -26);
        setOblique(!oblique);
      }}>3D view</button>}
      {props.project?.prepared && props.onPreview && !props.plan && !props.drawing && <button type="button" aria-pressed={!!props.preview}
        onClick={() => props.onPreview?.(!props.preview)}>Proposed concept</button>}
      {props.drawing === 'site' && assets?.coverage && <button type="button" onClick={() => {
        mapRef.current?.fitBounds(areaBounds(assets.coverage!), { padding: 30, pitch: 0, bearing: 0, duration: duration(450) });
      }}>Fit mapped context</button>}
      {satelliteAttribution && <button type="button" aria-pressed={satelliteVisible} onClick={() => {
        if (!satelliteVisible && !props.project && !props.boundary && !props.draft.length && referenceRaster) {
          mapRef.current?.fitBounds(referenceRaster.bounds, { padding: 24, maxZoom: 17, duration: duration(450) });
        }
        setImagery(!satelliteVisible);
      }}>{props.project ? 'Satellite' : 'Dharavi satellite'}</button>}
    </div>
    {props.comparisonLabel && <span className="p2-map-mode">{props.comparisonLabel}</span>}
    {warning && <div className="p2-map-warning" role="status">{warning}</div>}
    {(props.drawing || hasModel) && <div className="p2-map-key">{props.drawing === 'site' ? 'Click outside the study boundary to draw · dashed line shows mapped context' :
      props.drawing ? 'Click to add a point · drag a point to edit' :
      !props.before && (props.plan || props.preview) ? <div className="p2-legend">
        {props.preview ? <strong>Concept preview</strong> : <span><i className="p2-legend-build" />In construction</span>}
        <span><i className="p2-legend-transit" />Transit housing</span><span><i className="p2-legend-homes" />Permanent housing</span>
      </div> : 'Existing buildings · untagged heights are illustrative'}</div>}
    <div className="p2-map-attribution"><a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>
      {tileFallback && <> · <a href="https://openfreemap.org/">OpenFreeMap</a> · <a href="https://openmaptiles.org/">© OpenMapTiles</a></>}
      {(props.existingPreview || assets?.provenance.records.some(row => String(row.source).includes('Google'))) && ' · Google Open Buildings V3'}
      {satelliteVisible && ` · ${satelliteAttribution}`}</div>
  </section>;
}
