import type { ExpressionSpecification, FilterSpecification, GeoJSONSource, Map as MapInstance } from 'maplibre-gl';
import type { GeoJsonFeatureCollection } from '../components/spatial/spatialData';
import type { Phase, Selection } from './model';
import { buildingProgress, emptyGeometry, type TwinCatalog, type TwinPlan, type SceneMode } from './twinModel';

export const twinLayerIds = ['existing-volumes', 'departing-volumes', 'proposed-volumes'] as const;
const none: FilterSpecification = ['==', ['get', 'building_id'], ''];
const inBlocks = (ids: string[]): ExpressionSpecification => ['in', ['get', 'block_id'], ['literal', ids]];

export function enrichFootprints(data: GeoJsonFeatureCollection, catalog: TwinCatalog | null): GeoJsonFeatureCollection {
  return {
    type: 'FeatureCollection',
    features: data.features.map((feature) => {
      const buildingId = String(feature.properties?.building_id ?? '');
      return {
        ...feature,
        properties: { ...feature.properties, ...(catalog?.existing[buildingId] ?? {
          height_m: 4, height_source: 'Illustrative 4 m assumption',
        }) },
      };
    }),
  };
}

export function addTwinLayers(map: MapInstance) {
  map.setLight({ anchor: 'map', color: '#fff7ed', intensity: 0.64, position: [1.25, 235, 35] });
  if (map.getSource('buildings')) {
    for (const id of ['existing-volumes', 'departing-volumes']) {
      map.addLayer({
        id, type: 'fill-extrusion', source: 'buildings', minzoom: 13,
        filter: id === 'departing-volumes' ? none : ['has', 'building_id'],
        paint: {
          'fill-extrusion-height': ['to-number', ['get', 'height_m'], 4],
          'fill-extrusion-color': '#c2bcb1',
          'fill-extrusion-vertical-gradient': true,
          'fill-extrusion-opacity-transition': { duration: 0, delay: 0 },
        },
      });
    }
  }
  map.addSource('proposed', { type: 'geojson', data: emptyGeometry, promoteId: 'building_id' });
  map.addLayer({
    id: 'proposed-volumes', type: 'fill-extrusion', source: 'proposed', minzoom: 13, filter: none,
    paint: {
      'fill-extrusion-height': ['to-number', ['feature-state', 'height'], 0],
      'fill-extrusion-color': '#aecebf',
      'fill-extrusion-vertical-gradient': true,
    },
  });
}

export function setTwinGeometry(map: MapInstance, model: TwinPlan) {
  map.getSource<GeoJSONSource>('proposed')?.setData(model.geometry);
}

export interface SceneFrame {
  plan: TwinPlan;
  period: number;
  phases: ReadonlyMap<string, Phase>;
  mode: SceneMode;
  selected: Selection | null;
  speed: number;
  showBuildings: boolean;
  showActive: boolean;
  showComplete: boolean;
}

function setBuildingPaint(map: MapInstance, frame: SceneFrame) {
  const selected = frame.selected?.id ?? '';
  for (const id of ['existing-volumes', 'departing-volumes']) {
    if (!map.getLayer(id)) continue;
    map.setLayoutProperty(id, 'visibility', frame.showBuildings ? 'visible' : 'none');
    map.setPaintProperty(id, 'fill-extrusion-color', [
      'case', ['==', ['get', 'building_id'], selected], '#f1c177',
      ['step', ['to-number', ['get', 'clipped_area_m2'], 0],
        frame.mode === 'construction' ? '#9b9e99' : '#c3baac', 35, '#d6cec1', 95, '#b9b4aa'],
    ]);
  }
  map.setPaintProperty('proposed-volumes', 'fill-extrusion-color', [
    'case', ['==', ['get', 'building_id'], selected], '#f5d58d',
    ['<=', ['get', 'completion_period'], frame.period], frame.mode === 'massing' ? '#c1d4c9' : '#77b5a8',
    '#d1a15f',
  ]);
}

export function drawTwin(map: MapInstance, target: SceneFrame, previous: SceneFrame | null, animate: boolean) {
  const hasExisting = !!map.getLayer('existing-volumes');
  const sameModel = previous?.plan === target.plan;
  const forward = previous && (sameModel || previous.period === -1) && target.period === previous.period + 1;
  const eased = animate && forward;
  const cleared = [...target.phases].filter(([, phase]) => phase !== 'existing').map(([id]) => id);
  const departing = eased ? cleared.filter((id) => (previous.phases.get(id) ?? 'existing') === 'existing') : [];

  setBuildingPaint(map, target);
  if (hasExisting) {
    map.setFilter('existing-volumes', ['!', inBlocks(cleared)]);
    map.setFilter('footprints', ['!', inBlocks(cleared)]);
    map.setFilter('departing-volumes', departing.length ? inBlocks(departing) : none);
    map.setLayoutProperty('departing-volumes', 'visibility', departing.length && target.showBuildings ? 'visible' : 'none');
  }
  map.setFilter('proposed-volumes', [
    'all', ['<=', ['get', 'start_period'], target.period],
    ['case', ['<=', ['get', 'completion_period'], target.period], target.showComplete, target.showActive],
  ]);

  const growth = [...target.plan.byBuilding.values()].map((building) => {
    const end = building.height_m * buildingProgress(target.period, building.start_period, building.completion_period);
    const begins = target.period === building.start_period;
    const start = eased
      ? building.height_m * buildingProgress(previous.period, building.start_period, building.completion_period) : end;
    return { id: building.building_id, start, end, begins };
  });
  function updateGrowth(progress: number) {
    for (const { id, start, end, begins } of growth) {
      if (progress < 1 && start === end) continue;
      const position = begins ? Math.max(0, (progress - 0.25) / 0.75) : progress;
      map.setFeatureState({ source: 'proposed', id }, { height: start + (end - start) * position });
    }
  }
  if (!eased || (!departing.length && !growth.some(({ start, end }) => start !== end))) {
    updateGrowth(1);
    return () => {};
  }

  const began = performance.now();
  const duration = 700 / target.speed;
  let handle = 0;
  function step(now: number) {
    const elapsed = Math.min(1, Math.max(0, (now - began) / duration));
    const easedProgress = elapsed * elapsed * (3 - 2 * elapsed);
    updateGrowth(easedProgress);
    if (departing.length) map.setPaintProperty('departing-volumes', 'fill-extrusion-opacity', Math.max(0, 1 - elapsed * 1.55));
    if (elapsed < 1) handle = requestAnimationFrame(step);
    else if (departing.length) map.setLayoutProperty('departing-volumes', 'visibility', 'none');
  }
  handle = requestAnimationFrame(step);
  return () => cancelAnimationFrame(handle);
}
