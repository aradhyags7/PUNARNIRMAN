import type { CameraPreset } from './spatialTypes';

interface SpatialToolbarProps {
  preset: CameraPreset;
  onSelectPreset: (preset: CameraPreset) => void;
  onResetView: () => void;
}

export function SpatialToolbar({
  preset,
  onSelectPreset,
  onResetView,
}: SpatialToolbarProps) {
  return (
    <div className="spatial-toolbar" role="toolbar" aria-label="Camera controls">
      <button
        type="button"
        className={`toolbar-btn ${preset === 'top-down' ? 'is-active' : ''}`}
        onClick={() => onSelectPreset('top-down')}
      >
        Top-down
      </button>
      <button
        type="button"
        className={`toolbar-btn ${preset === 'perspective' ? 'is-active' : ''}`}
        onClick={() => onSelectPreset('perspective')}
      >
        Perspective
      </button>
      <button type="button" className="toolbar-btn" onClick={onResetView}>
        Reset view
      </button>
    </div>
  );
}
