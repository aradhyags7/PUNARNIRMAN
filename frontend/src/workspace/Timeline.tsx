import { blockName, phaseAt, rupees, type Plan, type Selection } from './model';

interface Props {
  plan: Plan | null;
  period: number;
  monthSize: number;
  playing: boolean;
  speed: number;
  selected: Selection | null;
  orderedIds: string[];
  onPeriod: (period: number) => void;
  onPlay: () => void;
  onSpeed: (speed: number) => void;
  onSelect: (selection: Selection) => void;
}

export function Timeline({ plan, period, monthSize, playing, speed, selected, orderedIds, onPeriod, onPlay, onSpeed, onSelect }: Props) {
  const last = (plan?.period_states.length ?? 1) - 1;
  const scale = Math.max(1, last);
  const selectedId = selected?.kind === 'block' ? selected.id : selected?.blockId;
  const rowWidth = { '--cursor': `${100 * period / scale}%` } as React.CSSProperties;
  const state = plan?.period_states[period];
  const starts = plan?.schedule.filter((item) => item.start_period === period).length ?? 0;
  const ends = state?.blocks_completed.length ?? 0;
  return (
    <section className="timeline" aria-labelledby="timeline-heading">
      <div className="timeline-head">
        <h2 id="timeline-heading">Redevelopment timeline</h2>
        <div className="transport">
          <button type="button" className="quiet" disabled={!plan} onClick={() => onPeriod(0)}>Restart</button>
          <button type="button" className="quiet" disabled={!plan || period === 0} onClick={() => onPeriod(period - 1)}>Previous</button>
          <button type="button" className="play" disabled={!plan} onClick={onPlay}>{playing ? 'Pause' : 'Play'}</button>
          <button type="button" className="quiet" disabled={!plan || period >= last} onClick={() => onPeriod(period + 1)}>Next</button>
          <select aria-label="Playback speed" value={speed} disabled={!plan} onChange={(event) => onSpeed(Number(event.target.value))}>
            <option value={1}>1×</option><option value={2}>2×</option><option value={4}>4×</option>
          </select>
        </div>
        <span className="timeline-period">{plan ? `Month ${period * monthSize} · Period ${period} of ${last}` : 'Awaiting verified plan'}</span>
      </div>
      {plan ? <>
        <div className="scrubber">
          <span>Month 0</span>
          <input type="range" aria-label="Planning period" min="0" max={last} value={period}
            onChange={(event) => onPeriod(Number(event.target.value))} />
          <span>Month {last * monthSize}</span>
        </div>
        {state && <div className="period-events" aria-label="Current period events">
          <span>{starts} {starts === 1 ? 'start' : 'starts'}</span>
          <span>{ends} {ends === 1 ? 'completion' : 'completions'}</span>
          <span>{rupees(state.construction_expenditure_inr)} committed</span>
          <span>{rupees(state.sale_revenue_inr)} received</span>
          <span>{rupees(state.cash_balance_inr)} available</span>
        </div>}
        <div className="gantt" aria-label="Construction schedule">
          {plan.schedule.map((item) => {
            const geometryId = plan.block_details?.[item.block_id]?.geometry_id ?? item.block_id;
            const label = blockName(geometryId, orderedIds);
            const chosen = selectedId === geometryId;
            return (
              <div className={`gantt-row${chosen ? ' is-selected' : ''}`} key={item.block_id}>
                <button type="button" className="gantt-name" aria-pressed={chosen}
                  onClick={() => onSelect({ kind: 'block', id: geometryId })} title={item.block_id}>{label}</button>
                <div className="gantt-track" style={rowWidth}>
                  <button type="button" className={`gantt-bar ${phaseAt(item, period)}`}
                    aria-label={`${label}, periods ${item.start_period} to ${item.completion_period}`}
                    title={`${item.configuration_id} · Periods ${item.start_period}–${item.completion_period}`}
                    onClick={() => onSelect({ kind: 'block', id: geometryId })}
                    style={{ left: `${100 * item.start_period / scale}%`, width: `${100 * (item.completion_period - item.start_period) / scale}%` }}>
                    <span>{item.start_period}–{item.completion_period}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </> : <p className="timeline-empty">Generate a plan to explore construction, housing and cash at each period.</p>}
    </section>
  );
}
