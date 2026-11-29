import type { SelectedFeature } from './spatialTypes';

interface FeatureInspectorProps {
  selected: SelectedFeature | null;
  candidates: SelectedFeature[];
  onSelectCandidate: (feature: SelectedFeature) => void;
  onClear: () => void;
}

function fmt(val: unknown): string {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'number') return Number.isFinite(val) ? val.toLocaleString() : '—';
  return String(val);
}

export function FeatureInspector({
  selected,
  candidates,
  onSelectCandidate,
  onClear,
}: FeatureInspectorProps) {
  return (
    <aside className="spatial-panel spatial-inspector" aria-label="Feature inspector">
      <div className="spatial-panel-head">
        <strong>Inspector</strong>
        {selected && (
          <button type="button" className="panel-collapse-btn" onClick={onClear}>
            Clear
          </button>
        )}
      </div>

      {!selected ? (
        <div className="inspector-empty">
          <p>
            Select a computational block or detected building footprint on the
            map when datasets are loaded.
          </p>
          <p className="inspector-note">
            <strong>Honest 3D policy:</strong> Perspective camera and spatial
            depth are active, but available datasets contain ground-level
            geometry only. No fabricated heights or terrain are rendered.
          </p>
        </div>
      ) : (
        <div className="inspector-body">
          {candidates.length > 1 && (
            <div className="inspector-candidates">
              <small>Overlapping features ({candidates.length})</small>
              <div className="candidate-pills">
                {candidates.map((c) => (
                  <button
                    key={`${c.layerId}-${c.id}`}
                    type="button"
                    className={`candidate-pill ${
                      c.layerId === selected.layerId && c.id === selected.id
                        ? 'is-active'
                        : ''
                    }`}
                    onClick={() => onSelectCandidate(c)}
                  >
                    {c.layerId === 'blocks'
                      ? 'Block'
                      : c.layerId === 'proposed-massing'
                        ? 'Proposed'
                        : 'Building'}{' '}
                    {c.id}
                  </button>
                ))}
              </div>
            </div>
          )}

          {selected.layerId === 'blocks' ? (
            <>
              <div className="inspector-type">Computational Block</div>
              <dl className="inspector-dl">
                <dt>block_id</dt>
                <dd>{fmt(selected.properties.block_id)}</dd>
                <dt>area_m2</dt>
                <dd>{fmt(selected.properties.area_m2)}</dd>
                <dt>building_count</dt>
                <dd>{fmt(selected.properties.building_count)}</dd>
                <dt>building_footprint_area_m2</dt>
                <dd>{fmt(selected.properties.building_footprint_area_m2)}</dd>
                <dt>building_coverage_ratio</dt>
                <dd>{fmt(selected.properties.building_coverage_ratio)}</dd>
                <dt>land_status</dt>
                <dd>{fmt(selected.properties.land_status)}</dd>
                <dt>partition_method</dt>
                <dd>{fmt(selected.properties.partition_method)}</dd>
              </dl>
              <p className="inspector-note">
                Computational unit only, not a cadastral parcel.{' '}
                <code>building_count</code> reflects detected source footprints,
                not households or residents. <code>land_status: unknown</code>{' '}
                does not imply approval.
              </p>
            </>
          ) : selected.layerId === 'proposed-massing' ? (
            <>
              <div className="inspector-type">Proposed Massing (Conceptual)</div>
              <dl className="inspector-dl">
                <dt>massing_id</dt>
                <dd>{fmt(selected.properties.massing_id)}</dd>
                <dt>height_m</dt>
                <dd>{fmt(selected.properties.height_m)}</dd>
                <dt>base_height_m</dt>
                <dd>{fmt(selected.properties.base_height_m ?? 0)}</dd>
                <dt>phase</dt>
                <dd>{fmt(selected.properties.phase)}</dd>
                <dt>status</dt>
                <dd>{fmt(selected.properties.status)}</dd>
                <dt>evidence_class</dt>
                <dd>{fmt(selected.properties.evidence_class)}</dd>
              </dl>
              <p className="inspector-note">
                Scenario-derived conceptual massing only. Not surveyed or
                verified existing reality.
              </p>
            </>
          ) : (
            <>
              <div className="inspector-type">Building Footprint</div>
              <dl className="inspector-dl">
                <dt>building_id</dt>
                <dd>{fmt(selected.properties.building_id)}</dd>
                <dt>confidence</dt>
                <dd>{fmt(selected.properties.confidence)}</dd>
                <dt>clipped_area_m2</dt>
                <dd>{fmt(selected.properties.clipped_area_m2)}</dd>
                <dt>height_m</dt>
                <dd>{fmt(selected.properties.height_m)}</dd>
                <dt>source</dt>
                <dd>{fmt(selected.properties.source)}</dd>
              </dl>
              <p className="inspector-note">
                Model-detected footprint only, not a verified household or
                occupancy record.
              </p>
            </>
          )}
        </div>
      )}
    </aside>
  );
}
