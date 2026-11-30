import type { ExpressionSpecification, FilterSpecification, GeoJSONSource, Map as MapInstance } from 'maplibre-gl';
import type { FeatureCollection } from 'geojson';
import type { GeoJsonFeatureCollection } from '../components/spatial/spatialData';
import type { Phase, Selection } from './model';
import { buildingProgress, emptyGeometry, type TwinCatalog, type TwinPlan, type SceneMode } from './twinModel';

export const twinLayerIds = ['existing-volumes', 'departing-volumes', 'proposed-podium', 'proposed-volumes', 'proposed-caps'] as const;
const none: FilterSpecification = ['==', ['get', 'building_id'], ''];
const inBlocks = (ids: string[]): ExpressionSpecification => ['in', ['get', 'block_id'], ['literal', ids]];
const PODIUM_MAX_HEIGHT_M = 3.6;

export function enrichFootprints(data: GeoJsonFeatureCollection, catalog: TwinCatalog | null): GeoJsonFeatureCollection {
  return {
    type: 'FeatureCollection',
    features: data.features.map((feature) => {
      const buildingId = String(feature.properties?.building_id ?? '');
      return {
        ...feature,
        properties: {
          ...feature.properties,
          ...(catalog?.existing[buildingId] ?? {
            height_m: 4,
            height_source: 'Illustrative 4 m assumption',
          }),
        },
      };
    }),
  };
}

export function addTwinLayers(map: MapInstance) {
  map.setLight({ anchor: 'map', color: '#fff8ee', intensity: 0.68, position: [1.3, 225, 38] });

  if (map.getSource('context-buildings')) {
    map.addLayer({
      id: 'context-volumes',
      type: 'fill-extrusion',
      source: 'context-buildings',
      minzoom: 13,
      paint: {
        'fill-extrusion-height': ['to-number', ['get', 'height_m'], 4],
        'fill-extrusion-base': 0,
        'fill-extrusion-color': [
          'case',
          ['>', ['to-number', ['get', 'height_m'], 4], 9],
          '#cfc9be',
          '#dcd7cd',
        ],
        'fill-extrusion-opacity': 0.8,
        'fill-extrusion-vertical-gradient': true,
      },
    });
  }

  if (map.getSource('buildings')) {
    for (const id of ['existing-volumes', 'departing-volumes']) {
      map.addLayer({
        id,
        type: 'fill-extrusion',
        source: 'buildings',
        minzoom: 13,
        filter: id === 'departing-volumes' ? none : ['has', 'building_id'],
        paint: {
          'fill-extrusion-height': ['to-number', ['get', 'height_m'], 4],
          'fill-extrusion-base': 0,
          'fill-extrusion-color': '#c2bcb1',
          'fill-extrusion-vertical-gradient': true,
          'fill-extrusion-opacity-transition': { duration: 0, delay: 0 },
        },
      });
    }
  }

  map.addSource('proposed', { type: 'geojson', data: emptyGeometry as FeatureCollection, promoteId: 'building_id' });

  map.addLayer({
    id: 'proposed-pad-outline',
    type: 'line',
    source: 'proposed',
    minzoom: 13,
    filter: none,
    paint: {
      'line-color': '#b77924',
      'line-width': 1.2,
      'line-opacity': 0.65,
    },
  });

  // Ground livelihood/entry podium (0 .. 3.6 m)
  map.addLayer({
    id: 'proposed-podium',
    type: 'fill-extrusion',
    source: 'proposed',
    minzoom: 13,
    filter: none,
    paint: {
      'fill-extrusion-base': 0,
      'fill-extrusion-height': ['to-number', ['feature-state', 'podiumHeight'], 0],
      'fill-extrusion-color': '#928e84',
      'fill-extrusion-vertical-gradient': true,
    },
  });

  // Upper residential rehabilitation mass (3.6 m .. animated height)
  map.addLayer({
    id: 'proposed-volumes',
    type: 'fill-extrusion',
    source: 'proposed',
    minzoom: 13,
    filter: none,
    paint: {
      'fill-extrusion-base': ['to-number', ['feature-state', 'podiumHeight'], 0],
      'fill-extrusion-height': ['to-number', ['feature-state', 'height'], 0],
      'fill-extrusion-color': '#aecebf',
      'fill-extrusion-vertical-gradient': true,
    },
  });

  // Architectural roof parapet / mechanical crown (+0.9 m on completed/near-top mass)
  map.addLayer({
    id: 'proposed-caps',
    type: 'fill-extrusion',
    source: 'proposed',
    minzoom: 13,
    filter: none,
    paint: {
      'fill-extrusion-base': ['to-number', ['feature-state', 'height'], 0],
      'fill-extrusion-height': ['to-number', ['feature-state', 'capHeight'], 0],
      'fill-extrusion-color': '#3f6e62',
      'fill-extrusion-vertical-gradient': true,
    },
  });
}

export function setTwinGeometry(map: MapInstance, model: TwinPlan) {
  map.getSource<GeoJSONSource>('proposed')?.setData(model.geometry as FeatureCollection);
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
  showContext?: boolean;
}

function setBuildingPaint(map: MapInstance, frame: SceneFrame) {
  const selected = frame.selected?.id ?? '';
  const showContext = frame.showContext ?? true;
  if (map.getLayer('context-volumes')) {
    map.setLayoutProperty('context-volumes', 'visibility', showContext && frame.showBuildings ? 'visible' : 'none');
    map.setPaintProperty('context-volumes', 'fill-extrusion-opacity', frame.mode === 'satellite' ? 0.52 : 0.78);
    map.setPaintProperty('context-volumes', 'fill-extrusion-color',
      frame.mode === 'construction' ? '#c9c6be' : '#dcd7cd'
    );
  }

  for (const id of ['existing-volumes', 'departing-volumes']) {
    if (!map.getLayer(id)) continue;
    map.setLayoutProperty(id, 'visibility', frame.showBuildings ? 'visible' : 'none');
    map.setPaintProperty(id, 'fill-extrusion-color', [
      'case',
      ['==', ['get', 'building_id'], selected],
      '#e5b45e',
      ['step', ['to-number', ['get', 'clipped_area_m2'], 0],
        frame.mode === 'construction' ? '#9fa39d' : '#c6beb0', 35, '#d5cdc0', 95, '#b6b0a6'],
    ]);
    map.setPaintProperty(id, 'fill-extrusion-opacity', frame.mode === 'satellite' ? 0.78 : 1.0);
  }

  if (map.getLayer('proposed-podium')) {
    map.setPaintProperty('proposed-podium', 'fill-extrusion-color', [
      'case',
      ['==', ['get', 'building_id'], selected],
      '#d9aa56',
      ['<=', ['get', 'completion_period'], frame.period],
      frame.mode === 'massing' ? '#8ea69a' : '#3f766a',
      '#a87834',
    ]);
  }

  if (map.getLayer('proposed-volumes')) {
    map.setPaintProperty('proposed-volumes', 'fill-extrusion-color', [
      'case',
      ['==', ['get', 'building_id'], selected],
      '#f1cb7c',
      ['<=', ['get', 'completion_period'], frame.period],
      frame.mode === 'massing' ? '#c5d8cd' : '#64a797',
      '#cf994f',
    ]);
  }

  if (map.getLayer('proposed-caps')) {
    map.setPaintProperty('proposed-caps', 'fill-extrusion-color', [
      'case',
      ['==', ['get', 'building_id'], selected],
      '#cfa24a',
      ['<=', ['get', 'completion_period'], frame.period],
      frame.mode === 'massing' ? '#7b9488' : '#35685c',
      '#9d6d2b',
    ]);
  }

  if (map.getLayer('proposed-pad-outline')) {
    map.setPaintProperty('proposed-pad-outline', 'line-color', [
      'case',
      ['<=', ['get', 'completion_period'], frame.period],
      '#35685c',
      '#b77924',
    ]);
  }
}

export function drawTwin(map: MapInstance, target: SceneFrame, previous: SceneFrame | null, animate: boolean) {
  const hasExisting = !!map.getLayer('existing-volumes');
  const sameModel = previous?.plan === target.plan;
  const adjacentStep = previous && (sameModel || previous.period === -1)
    && Math.abs(target.period - previous.period) === 1;
  const eased = animate && adjacentStep;
  const forward = !previous || target.period >= previous.period;

  const cleared = [...target.phases].filter(([, phase]) => phase !== 'existing').map(([id]) => id);
  const departing = eased && forward
    ? cleared.filter((id) => (previous.phases.get(id) ?? 'existing') === 'existing')
    : [];

  setBuildingPaint(map, target);
  if (hasExisting) {
    map.setFilter('existing-volumes', ['!', inBlocks(cleared)]);
    map.setFilter('footprints', ['!', inBlocks(cleared)]);
    map.setFilter('departing-volumes', departing.length ? inBlocks(departing) : none);
    map.setLayoutProperty('departing-volumes', 'visibility', departing.length && target.showBuildings ? 'visible' : 'none');
  }

  const proposedFilter: FilterSpecification = [
    'all',
    ['<=', ['get', 'start_period'], target.period],
    ['case', ['<=', ['get', 'completion_period'], target.period], target.showComplete, target.showActive],
  ];
  for (const layerId of ['proposed-pad-outline', 'proposed-podium', 'proposed-volumes', 'proposed-caps']) {
    if (map.getLayer(layerId)) {
      map.setFilter(layerId, proposedFilter);
    }
  }

  const growth = [...target.plan.byBuilding.values()].map((building) => {
    const end = building.height_m * buildingProgress(target.period, building.start_period, building.completion_period);
    const begins = target.period === building.start_period && forward;
    const start = eased
      ? building.height_m * buildingProgress(previous.period, building.start_period, building.completion_period)
      : end;
    return {
      id: building.building_id,
      fullHeight: building.height_m,
      start,
      end,
      begins,
      completed: target.period >= building.completion_period,
    };
  });

  function updateGrowth(progress: number) {
    for (const { id, fullHeight, start, end, begins, completed } of growth) {
      if (progress < 1 && start === end) continue;
      const position = begins ? Math.max(0, (progress - 0.2) / 0.8) : progress;
      const h = start + (end - start) * position;
      const podium = Math.min(h, Math.min(PODIUM_MAX_HEIGHT_M, fullHeight * 0.25));
      const cap = completed || h >= fullHeight * 0.94 ? h + 0.9 : h;
      map.setFeatureState({ source: 'proposed', id }, {
        height: h,
        podiumHeight: podium,
        capHeight: cap,
      });
    }
  }

  if (!eased || (!departing.length && !growth.some(({ start, end }) => start !== end))) {
    updateGrowth(1);
    return () => {};
  }

  const began = performance.now();
  const duration = 680 / target.speed;
  let handle = 0;
  function step(now: number) {
    const elapsed = Math.min(1, Math.max(0, (now - began) / duration));
    const easedProgress = elapsed * elapsed * (3 - 2 * elapsed);
    updateGrowth(easedProgress);
    if (departing.length) {
      map.setPaintProperty('departing-volumes', 'fill-extrusion-opacity', Math.max(0, 1 - elapsed * 1.55));
    }
    if (elapsed < 1) {
      handle = requestAnimationFrame(step);
    } else if (departing.length) {
      map.setLayoutProperty('departing-volumes', 'visibility', 'none');
    }
  }
  handle = requestAnimationFrame(step);
  return () => cancelAnimationFrame(handle);
}
