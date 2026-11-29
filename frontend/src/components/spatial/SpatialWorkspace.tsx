import { useCallback, useState } from 'react';
import type { Theme } from '../../hooks/useTheme';
import { FeatureInspector } from './FeatureInspector';
import { SpatialCanvas } from './SpatialCanvas';
import { SpatialLayers } from './SpatialLayers';
import { SpatialToolbar } from './SpatialToolbar';
import { DHARAVI_CENTER, DHARAVI_DEFAULT_ZOOM } from './spatialData';
import type {
  CameraPreset,
  MapViewportInfo,
  SelectedFeature,
  SpatialLayerId,
  SpatialLayerState,
} from './spatialTypes';

const INITIAL_LAYERS: SpatialLayerState[] = [
  {
    id: 'boundary',
    label: 'Provisional study boundary',
    provenance: 'Provisional',
    status: 'loading',
    visible: true,
  },
  {
    id: 'blocks',
    label: 'Computational blocks',
    provenance: 'Model-derived',
    status: 'loading',
    visible: true,
  },
  {
    id: 'buildings',
    label: 'Building footprints (min)',
    provenance: 'Model-derived',
    status: 'loading',
    visible: true,
  },
  {
    id: 'proposed-massing',
    label: 'Proposed massing',
    provenance: 'Scenario-derived',
    status: 'unavailable',
    visible: true,
    error: 'No scenario massing data supplied.',
  },
  {
    id: 'roads',
    label: 'Contextual roads',
    provenance: 'Optional',
    status: 'loading',
    visible: true,
  },
  {
    id: 'satellite',
    label: 'Satellite RGB',
    provenance: 'Optional',
    status: 'loading',
    visible: true,
  },
];

export function SpatialWorkspace({
  theme,
  proposedMassing = null,
}: {
  theme: Theme;
  proposedMassing?: unknown;
}) {
  const [layers, setLayers] = useState<SpatialLayerState[]>(INITIAL_LAYERS);
  const [layersCollapsed, setLayersCollapsed] = useState(false);
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('top-down');
  const [resetSignal, setResetSignal] = useState(0);
  const [selected, setSelected] = useState<SelectedFeature | null>(null);
  const [candidates, setCandidates] = useState<SelectedFeature[]>([]);
  const [viewport, setViewport] = useState<MapViewportInfo>({
    lng: DHARAVI_CENTER[0],
    lat: DHARAVI_CENTER[1],
    zoom: DHARAVI_DEFAULT_ZOOM,
    pitch: 0,
    bearing: 0,
  });

  const handleLayerUpdate = useCallback(
    (id: SpatialLayerId, patch: Partial<SpatialLayerState>) => {
      setLayers((prev) =>
        prev.map((layer) => (layer.id === id ? { ...layer, ...patch } : layer))
      );
    },
    []
  );

  const handleToggleLayer = useCallback((id: SpatialLayerId) => {
    setLayers((prev) =>
      prev.map((layer) =>
        layer.id === id ? { ...layer, visible: !layer.visible } : layer
      )
    );
  }, []);

  const handleSelectFeatures = useCallback(
    (primary: SelectedFeature | null, all: SelectedFeature[]) => {
      setSelected(primary);
      setCandidates(all);
    },
    []
  );

  const publishedLayers = layers.filter((l) => l.id !== 'proposed-massing');
  const loadedCount = publishedLayers.filter((l) => l.status === 'loaded').length;
  const satelliteLayer = layers.find((l) => l.id === 'satellite');

  return (
    <section className="spatial-immersive" aria-label="Spatial Planning Workspace">
      <div className="spatial-stage">
        <SpatialCanvas
          theme={theme}
          cameraPreset={cameraPreset}
          resetSignal={resetSignal}
          layers={layers}
          selected={selected}
          proposedMassing={proposedMassing}
          onLayerUpdate={handleLayerUpdate}
          onSelectFeatures={handleSelectFeatures}
          onViewportChange={setViewport}
        />

        <SpatialToolbar
          preset={cameraPreset}
          onSelectPreset={setCameraPreset}
          onResetView={() => {
            setCameraPreset('top-down');
            setResetSignal((n) => n + 1);
          }}
        />

        <SpatialLayers
          layers={layers}
          collapsed={layersCollapsed}
          onToggleCollapse={() => setLayersCollapsed((c) => !c)}
          onToggleLayer={handleToggleLayer}
        />

        <FeatureInspector
          selected={selected}
          candidates={candidates}
          onSelectCandidate={setSelected}
          onClear={() => {
            setSelected(null);
            setCandidates([]);
          }}
        />
      </div>

      <div className="spatial-status-strip" role="status">
        <span>
          {viewport.lat.toFixed(4)}°N, {viewport.lng.toFixed(4)}°E
        </span>
        <span>
          Zoom {viewport.zoom.toFixed(1)} · Pitch {Math.round(viewport.pitch)}° · Bearing{' '}
          {Math.round(viewport.bearing)}°
        </span>
        <span>
          {loadedCount}/{publishedLayers.length} layers loaded
          {loadedCount === 0 ? ' (awaiting published Dharavi assets)' : ''}
        </span>
        {satelliteLayer?.attribution && (
          <span>{satelliteLayer.attribution}</span>
        )}
      </div>
    </section>
  );
}
