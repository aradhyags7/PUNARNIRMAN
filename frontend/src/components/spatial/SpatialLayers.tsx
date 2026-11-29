import type { SpatialLayerId, SpatialLayerState } from './spatialTypes';

interface SpatialLayersProps {
  layers: SpatialLayerState[];
  collapsed: boolean;
  onToggleCollapse: () => void;
  onToggleLayer: (id: SpatialLayerId) => void;
}

export function SpatialLayers({
  layers,
  collapsed,
  onToggleCollapse,
  onToggleLayer,
}: SpatialLayersProps) {
  return (
    <aside
      className={`spatial-panel spatial-layers ${collapsed ? 'is-collapsed' : ''}`}
      aria-label="Geographic layers"
    >
      <div className="spatial-panel-head">
        {!collapsed && <strong>Layers</strong>}
        <button
          type="button"
          className="panel-collapse-btn"
          onClick={onToggleCollapse}
          aria-expanded={!collapsed}
          aria-label={collapsed ? 'Expand layers panel' : 'Collapse layers panel'}
        >
          {collapsed ? '»' : '«'}
        </button>
      </div>

      {!collapsed && (
        <div className="spatial-layer-list">
          {layers.map((layer) => {
            const canToggle = layer.status === 'loaded';
            return (
              <div key={layer.id} className="spatial-layer-item">
                <label className="layer-toggle-row">
                  <input
                    type="checkbox"
                    checked={layer.visible && canToggle}
                    disabled={!canToggle}
                    onChange={() => onToggleLayer(layer.id)}
                  />
                  <span className="layer-name">{layer.label}</span>
                </label>
                <div className="layer-meta">
                  <span className={`layer-status status-${layer.status}`}>
                    {layer.status === 'loaded'
                      ? `Loaded${typeof layer.featureCount === 'number' ? ` (${layer.featureCount})` : ''}`
                      : layer.status === 'loading'
                        ? 'Loading…'
                        : layer.status === 'invalid'
                          ? 'Invalid'
                          : 'Unavailable'}
                  </span>
                  <span className="layer-prov">{layer.provenance}</span>
                </div>
                {layer.id === 'buildings' &&
                  layer.status === 'loaded' &&
                  layer.heightCount === 0 && (
                    <div
                      className="layer-error"
                      style={{
                        marginTop: '2px',
                        paddingLeft: '22px',
                        fontSize: '10px',
                        color: 'var(--text-muted)',
                        overflowWrap: 'anywhere',
                      }}
                    >
                      2D footprints only (no height data)
                    </div>
                  )}
                {(layer.status === 'unavailable' || layer.status === 'invalid') &&
                  layer.error && (
                    <div
                      className="layer-error"
                      style={{
                        marginTop: '2px',
                        paddingLeft: '22px',
                        fontSize: '10px',
                        color: 'var(--text-muted)',
                        overflowWrap: 'anywhere',
                      }}
                    >
                      {layer.error}
                    </div>
                  )}
              </div>
            );
          })}
        </div>
      )}
    </aside>
  );
}
