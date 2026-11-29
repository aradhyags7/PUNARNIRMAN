import type { ExpressionSpecification, FilterSpecification, GeoJSONSource, Map as MapInstance } from 'maplibre-gl';
import type { GeoJsonFeatureCollection } from '../components/spatial/spatialData';
import type { Phase, Selection } from './model';
import {
  DEFAULT_SUN_TIME_HOURS, DEFAULT_THREE_LAYER_TOGGLES, USE_THREE_BUILDINGS,
  type ThreeLayerToggles,
} from './three/config';
import type { QualityTier } from './three/autoQuality';
import type { BuildingsLayer } from './three/BuildingsLayer';
import { buildingProgress, emptyGeometry, type TwinCatalog, type TwinPlan, type SceneMode } from './twinModel';

export const twinLayerIds = ['existing-volumes', 'departing-volumes', 'proposed-volumes', 'proposed-footprints'] as const;
const none: FilterSpecification = ['==', ['get', 'building_id'], ''];
const inBlocks = (ids: string[]): ExpressionSpecification => ['in', ['get', 'block_id'], ['literal', ids]];
const threeBuildingLayers = new WeakMap<MapInstance, BuildingsLayer>();
const threeFallbackActive = new WeakMap<MapInstance, boolean>();
const disposedTwinMaps = new WeakMap<MapInstance, boolean>();
const pendingTwinPlans = new WeakMap<MapInstance, TwinPlan>();
const pendingSceneFrames = new WeakMap<MapInstance, SceneFrame>();
const pendingLayerToggles = new WeakMap<MapInstance, Partial<ThreeLayerToggles>>();
const pendingSunHours = new WeakMap<MapInstance, number>();
const pendingFallbackCallbacks = new WeakMap<MapInstance, (reason: string) => void>();

export interface TwinLayerCallbacks {
  initialToggles?: Partial<ThreeLayerToggles>;
  initialSunHours?: number;
  deferUntilIdle?: boolean;
  onReady?: (stats: { compileMs: number }) => void;
  onAutoQuality?: (tier: QualityTier, message: string) => void;
  onFallback?: (message: string) => void;
}

export function getThreeBuildingsLayer(map: MapInstance): BuildingsLayer | undefined {
  return threeBuildingLayers.get(map);
}

export function cleanupTwinLayers(map: MapInstance): void {
  disposedTwinMaps.set(map, true);
  threeBuildingLayers.delete(map);
}

export function setThreeLayerToggles(map: MapInstance, toggles: Partial<ThreeLayerToggles>): void {
  const merged = { ...(pendingLayerToggles.get(map) ?? DEFAULT_THREE_LAYER_TOGGLES), ...toggles };
  pendingLayerToggles.set(map, merged);
  threeBuildingLayers.get(map)?.setLayerToggles(toggles);
}

export function setThreeSunTimeHours(map: MapInstance, hours: number): void {
  pendingSunHours.set(map, hours);
  threeBuildingLayers.get(map)?.setSunTimeHours(hours);
}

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

function addLegacyVolumeLayers(
  map: MapInstance,
  includeExisting: boolean,
  includeProposed: boolean,
  skipIfExists = false,
): void {
  if (includeExisting && map.getSource('buildings')) {
    for (const id of ['existing-volumes', 'departing-volumes']) {
      if (skipIfExists && map.getLayer(id)) continue;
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
  if (includeProposed && (!skipIfExists || !map.getLayer('proposed-volumes'))) {
    map.addLayer({
      id: 'proposed-volumes', type: 'fill-extrusion', source: 'proposed', minzoom: 13, filter: none,
      paint: {
        'fill-extrusion-height': ['to-number', ['feature-state', 'height'], 0],
        'fill-extrusion-color': '#aecebf',
        'fill-extrusion-vertical-gradient': true,
      },
    });
  }
}

export function triggerThreeRuntimeFallback(map: MapInstance, layerIdToRemove?: string): void {
  if (threeFallbackActive.get(map)) return;
  threeFallbackActive.set(map, true);

  const existing = threeBuildingLayers.get(map);
  if (existing) {
    threeBuildingLayers.delete(map);
    try {
      if (typeof map.getLayer === 'function' && map.getLayer(existing.id)) {
        map.removeLayer(existing.id);
      }
    } catch {
      // ignore MapLibre cleanup errors during fallback
    }
    try {
      existing.dispose();
    } catch {
      // ignore dispose errors during fallback
    }
  } else if (layerIdToRemove && typeof map.getLayer === 'function' && map.getLayer(layerIdToRemove)) {
    try {
      map.removeLayer(layerIdToRemove);
    } catch {
      // ignore
    }
  }

  addLegacyVolumeLayers(map, true, true, true);
  const lastPlan = pendingTwinPlans.get(map);
  if (lastPlan) {
    map.getSource<GeoJSONSource>('proposed')?.setData(lastPlan.geometry);
  }
  const lastFrame = pendingSceneFrames.get(map);
  if (lastFrame) {
    drawTwin(map, lastFrame, null, false);
  }
  pendingFallbackCallbacks.get(map)?.('3D WebGL view unavailable — switched to simplified extrusions.');
}

function isThreePathActive(map: MapInstance): boolean {
  return USE_THREE_BUILDINGS && !threeFallbackActive.get(map);
}

export async function addTwinLayers(
  map: MapInstance,
  existingBuildings?: GeoJsonFeatureCollection | null,
  roads?: GeoJsonFeatureCollection | null,
  blocks?: GeoJsonFeatureCollection | null,
  callbacks: TwinLayerCallbacks = {},
): Promise<BuildingsLayer | null> {
  disposedTwinMaps.set(map, false);
  threeFallbackActive.set(map, false);
  if (callbacks.initialToggles) {
    pendingLayerToggles.set(map, { ...DEFAULT_THREE_LAYER_TOGGLES, ...callbacks.initialToggles });
  }
  if (typeof callbacks.initialSunHours === 'number') {
    pendingSunHours.set(map, callbacks.initialSunHours);
  }
  if (callbacks.onFallback) {
    pendingFallbackCallbacks.set(map, callbacks.onFallback);
  }

  map.setLight({ anchor: 'map', color: '#fff7ed', intensity: 0.64, position: [1.25, 235, 35] });
  if (!USE_THREE_BUILDINGS) {
    addLegacyVolumeLayers(map, true, false);
  }

  map.addSource('proposed', { type: 'geojson', data: emptyGeometry, promoteId: 'building_id' });
  if (USE_THREE_BUILDINGS) {
    map.addLayer({
      id: 'proposed-footprints',
      type: 'fill',
      source: 'proposed',
      minzoom: 13,
      filter: none,
      paint: { 'fill-color': '#77b5a8', 'fill-opacity': 0.01 },
    });
  } else {
    addLegacyVolumeLayers(map, false, true);
  }

  if (!USE_THREE_BUILDINGS || !existingBuildings?.features.length) {
    callbacks.onReady?.({ compileMs: 0 });
    return null;
  }

  const mountThree = async (): Promise<BuildingsLayer | null> => {
    try {
      const { BuildingsLayer: ThreeBuildingsLayer } = await import('./three/BuildingsLayer');
      if (disposedTwinMaps.get(map) || threeFallbackActive.get(map)) {
        return null;
      }
      const initialToggles = pendingLayerToggles.get(map) ?? callbacks.initialToggles;
      const initialSunHours = pendingSunHours.get(map) ?? callbacks.initialSunHours ?? DEFAULT_SUN_TIME_HOURS;
      const layer = new ThreeBuildingsLayer(
        existingBuildings.features,
        pendingSceneFrames.get(map)?.mode ?? 'massing',
        undefined,
        roads?.features ?? [],
        blocks?.features ?? [],
        {
          initialToggles,
          initialSunHours,
          onReady: callbacks.onReady,
          onAutoQuality: callbacks.onAutoQuality,
          onRuntimeError: () => triggerThreeRuntimeFallback(map, layer.id),
        },
      );
      threeBuildingLayers.set(map, layer);
      map.addLayer(layer);

      const cachedPlan = pendingTwinPlans.get(map);
      if (cachedPlan) {
        layer.setProposedTowers(cachedPlan.geometry.features);
      }
      const cachedFrame = pendingSceneFrames.get(map);
      if (cachedFrame) {
        drawTwin(map, cachedFrame, null, false);
      }
      return layer;
    } catch {
      if (!disposedTwinMaps.get(map)) {
        triggerThreeRuntimeFallback(map);
      }
      return null;
    }
  };

  const shouldDefer = callbacks.deferUntilIdle !== false && typeof map.once === 'function';
  if (!shouldDefer) {
    return mountThree();
  }

  return new Promise<BuildingsLayer | null>((resolve) => {
    map.once('idle', () => {
      if (disposedTwinMaps.get(map)) {
        resolve(null);
        return;
      }
      void mountThree().then(resolve);
    });
  });
}

export function setTwinGeometry(map: MapInstance, model: TwinPlan) {
  pendingTwinPlans.set(map, model);
  map.getSource<GeoJSONSource>('proposed')?.setData(model.geometry);
  if (isThreePathActive(map)) {
    threeBuildingLayers.get(map)?.setProposedTowers(model.geometry.features);
  }
}

export interface SceneFrame {
  plan: TwinPlan;
  period: number;
  phases: ReadonlyMap<string, Phase>;
  mode: SceneMode;
  selected: Selection | null;
  speed: number;
  showBuildings: boolean;
  showRoads?: boolean;
  showActive: boolean;
  showComplete: boolean;
}

function setBuildingPaint(map: MapInstance, frame: SceneFrame) {
  const selected = frame.selected?.id ?? '';
  if (isThreePathActive(map)) {
    const threeLayer = threeBuildingLayers.get(map);
    if (threeLayer) {
      threeLayer.setVisible(frame.showBuildings);
      threeLayer.setRoadsVisible(frame.showRoads ?? true);
      threeLayer.setMode(frame.mode);
      threeLayer.setSelectedBuildingId(frame.selected?.kind === 'building' ? frame.selected.id : null);
      threeLayer.setSelectedProposed(
        frame.selected?.kind === 'proposed' ? frame.selected.id : null,
        frame.selected?.kind === 'block' ? frame.selected.id : frame.selected?.blockId ?? null,
      );
    }
  } else {
    for (const id of ['existing-volumes', 'departing-volumes']) {
      if (!map.getLayer(id)) continue;
      map.setLayoutProperty(id, 'visibility', frame.showBuildings ? 'visible' : 'none');
      map.setPaintProperty(id, 'fill-extrusion-color', [
        'case', ['==', ['get', 'building_id'], selected], '#f1c177',
        ['step', ['to-number', ['get', 'clipped_area_m2'], 0],
          frame.mode === 'construction' ? '#9b9e99' : '#c3baac', 35, '#d6cec1', 95, '#b9b4aa'],
      ]);
    }
    if (map.getLayer('proposed-volumes')) {
      map.setPaintProperty('proposed-volumes', 'fill-extrusion-color', [
        'case', ['==', ['get', 'building_id'], selected], '#f5d58d',
        ['<=', ['get', 'completion_period'], frame.period], frame.mode === 'massing' ? '#c1d4c9' : '#77b5a8',
        '#d1a15f',
      ]);
    }
  }
}

function effectiveProgress(frame: SceneFrame, start: number, completion: number): number {
  if (frame.period < start) return 0;
  if (frame.period >= completion) return frame.showComplete ? 1 : 0;
  return frame.showActive ? buildingProgress(frame.period, start, completion) : 0;
}

export function drawTwin(map: MapInstance, target: SceneFrame, previous: SceneFrame | null, animate: boolean) {
  pendingSceneFrames.set(map, target);
  const useThree = isThreePathActive(map);
  const hasExisting = !useThree && !!map.getLayer('existing-volumes');
  const sameModel = previous?.plan === target.plan;
  const forward = previous && (sameModel || previous.period === -1) && target.period === previous.period + 1;
  const eased = animate && forward;
  const cleared = [...target.phases].filter(([, phase]) => phase !== 'existing').map(([id]) => id);
  const activeIds = [...target.phases].filter(([, phase]) => phase === 'active').map(([id]) => id);
  const departing = eased ? cleared.filter((id) => (previous.phases.get(id) ?? 'existing') === 'existing') : [];

  setBuildingPaint(map, target);
  if (useThree) {
    if (map.getLayer('footprints')) {
      map.setFilter('footprints', ['!', inBlocks(cleared)]);
    }
    threeBuildingLayers.get(map)?.setClearedBlocks(cleared, {
      fadeMs: eased ? 700 / target.speed : 0,
      activeIds,
    });
  } else if (hasExisting) {
    map.setFilter('existing-volumes', ['!', inBlocks(cleared)]);
    map.setFilter('footprints', ['!', inBlocks(cleared)]);
    map.setFilter('departing-volumes', departing.length ? inBlocks(departing) : none);
    map.setLayoutProperty('departing-volumes', 'visibility', departing.length && target.showBuildings ? 'visible' : 'none');
  }
  const proposedLayerId = useThree ? 'proposed-footprints' : 'proposed-volumes';
  if (map.getLayer(proposedLayerId)) {
    map.setFilter(proposedLayerId, [
      'all', ['<=', ['get', 'start_period'], target.period],
      ['case', ['<=', ['get', 'completion_period'], target.period], target.showComplete, target.showActive],
    ]);
  }

  const growth = [...target.plan.byBuilding.values()].map((building) => {
    const endP = effectiveProgress(target, building.start_period, building.completion_period);
    const begins = target.period === building.start_period;
    const startP = eased && previous
      ? effectiveProgress(previous, building.start_period, building.completion_period)
      : endP;
    return {
      id: building.building_id,
      heightM: building.height_m,
      startP,
      endP,
      begins,
    };
  });

  function updateGrowth(progress: number) {
    if (useThree) {
      const progressMap = new Map<string, number>();
      for (const { id, startP, endP, begins } of growth) {
        const position = begins ? Math.max(0, (progress - 0.25) / 0.75) : progress;
        progressMap.set(id, startP + (endP - startP) * position);
      }
      threeBuildingLayers.get(map)?.setProposedProgress(progressMap, progress < 1);
      return;
    }
    for (const { id, heightM, startP, endP, begins } of growth) {
      if (progress < 1 && startP === endP) continue;
      const position = begins ? Math.max(0, (progress - 0.25) / 0.75) : progress;
      map.setFeatureState({ source: 'proposed', id }, { height: heightM * (startP + (endP - startP) * position) });
    }
  }
  const hasDepartingFade = !useThree && departing.length > 0;
  if (!eased || (!hasDepartingFade && !growth.some(({ startP, endP }) => startP !== endP))) {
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
    if (hasDepartingFade) map.setPaintProperty('departing-volumes', 'fill-extrusion-opacity', Math.max(0, 1 - elapsed * 1.55));
    if (elapsed < 1) handle = requestAnimationFrame(step);
    else if (hasDepartingFade) map.setLayoutProperty('departing-volumes', 'visibility', 'none');
  }
  handle = requestAnimationFrame(step);
  return () => cancelAnimationFrame(handle);
}
