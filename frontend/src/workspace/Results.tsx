import type { ReactNode } from 'react';
import { BenchmarkComparison } from '../components/comparison/BenchmarkComparison';
import type { StudyData } from './StudyMap';
import { ABOUT_3D_ILLUSTRATIVE_DATA, ABOUT_3D_SURVEYED_DATA, USE_THREE_BUILDINGS } from './three/config';
import type { SceneView, TwinPlan } from './twinModel';
import {
  blockName, number, phaseAt, rupees, totalHousing, type Diagnostics, type Housing,
  type Plan, type Report, type ScenarioData, type Selection,
} from './model';

const phases = { existing: 'Existing', active: 'In construction', complete: 'Completed' };

function Row({ label, value, title }: { label: string; value: ReactNode; title?: string }) {
  return <div className="data-row"><dt>{label}</dt><dd title={title}>{value}</dd></div>;
}

function HousingRows({ value }: { value?: Housing | null }) {
  return <dl className="data-rows housing">
    <Row label="Standard" value={number(value?.standard)} />
    <Row label="Accessible" value={number(value?.accessible)} />
    <Row label="Livelihood" value={number(value?.livelihood)} />
  </dl>;
}

export function CashChart({ plan, period, original }: { plan: Plan; period: number; original?: Plan }) {
  const series = [plan, original].filter((item): item is Plan => !!item);
  const values = series.flatMap((item) => item.period_states.map((state) => state.cash_balance_inr));
  const top = Math.max(1, ...values);
  const bottom = Math.min(0, ...values);
  const last = Math.max(1, ...series.map((item) => item.period_states.length - 1));
  const x = (time: number) => 20 + 260 * time / last;
  const y = (value: number) => 95 - 75 * (value - bottom) / (top - bottom);
  const zeroY = y(0);
  const path = (item: Plan) => item.period_states.map((state, index) =>
    index === 0 ? `M ${x(state.period)} ${y(state.cash_balance_inr)}`
      : `H ${x(state.period)} V ${y(state.cash_balance_inr)}`).join(' ');
  const selected = plan.period_states[period];
  return (
    <figure className="cash-chart">
      <figcaption>Cash balance {original && <span className="chart-key"><i/>Original<i/>Revised</span>}</figcaption>
      <svg viewBox="0 0 300 123" role="img" aria-label="Replayed period-end cash balance with zero reference">
        <path d={`M 20 ${zeroY} H 280`} stroke="#a4aead" strokeDasharray="3 3" fill="none" />
        <text x="2" y={zeroY - 4} className="axis-label">₹0</text>
        {original && <path d={path(original)} stroke="#7f8ba1" strokeWidth="2" fill="none" />}
        <path d={path(plan)} stroke="#287a58" strokeWidth="2.5" fill="none" />
        {selected && <>
          <path d={`M ${x(period)} 17 V 97`} stroke="#9da8a3" strokeDasharray="2 3" fill="none" />
          <circle cx={x(period)} cy={y(selected.cash_balance_inr)} r="3.5" fill="#245e50" stroke="white" />
        </>}
        <text x="20" y="115" className="axis-label">Period 0</text>
        <text x="280" y="115" textAnchor="end" className="axis-label">Period {last}</text>
      </svg>
    </figure>
  );
}

interface InspectorProps {
  selection: Selection | null;
  study: StudyData | null;
  scenario: ScenarioData | null;
  plan: Plan | null;
  period: number;
  monthSize: number;
  orderedIds: string[];
  twin: TwinPlan;
  onSelect: (selection: Selection | null) => void;
}

function Inspector({ selection, study, scenario, plan, period, monthSize, orderedIds, twin, onSelect }: InspectorProps) {
  if (!selection) return null;
  if (selection.kind === 'proposed') {
    const feature = twin.byBuilding.get(selection.id);
    if (!feature) return null;
    return <section className="rail-section" aria-label="Selected proposed building">
      <div className="section-title"><h2>Rehabilitation envelope</h2><button className="quiet" onClick={() => onSelect(null)}>Clear</button></div>
      <p className="subtle">{blockName(feature.geometry_id, orderedIds)} · {feature.configuration_id}</p>
      <dl className="data-rows">
        <Row label="Concept height" value={`${number(feature.height_m)} m`} />
        <Row label="Assumed floors" value={number(feature.floors)} />
        <Row label="Footprint area" value={`${number(feature.footprint_area_m2)} m²`} />
        <Row label="Gross floor area" value={`${number(feature.gross_floor_area_m2)} m²`} />
        <Row label="Phase" value={period < feature.start_period ? 'Scheduled' : period >= feature.completion_period ? 'Completed' : 'In construction'} />
        <Row label="Start → completion" value={`Month ${feature.start_period * monthSize} → ${feature.completion_period * monthSize}`} />
      </dl>
      <p className="subtle">The conceptual envelope represents building mass. Housing is assigned at block level.</p>
      <button className="secondary" onClick={() => onSelect({ kind: 'block', id: feature.geometry_id })}>Inspect containing block</button>
    </section>;
  }
  if (selection.kind === 'building') {
    const feature = study?.buildings.status === 'loaded' ? study.buildings.data.features.find((f) => f.properties?.building_id === selection.id) : undefined;
    const properties = feature?.properties;
    const massing = study?.twin?.existing[selection.id];
    return <section className="rail-section" aria-label="Selected footprint">
      <div className="section-title"><h2>Building footprint</h2><button className="quiet" onClick={() => onSelect(null)}>Clear</button></div>
      <dl className="data-rows">
        <Row label="Clipped area" value={typeof properties?.clipped_area_m2 === 'number' ? `${number(properties.clipped_area_m2)} m²` : '—'} />
        <Row label="Detection confidence" value={typeof properties?.confidence === 'number' ? number(properties.confidence) : '—'} />
        <Row label="Source" value="Google Open Buildings V3" />
        <Row label="Height shown" value={`${number(massing?.height_m ?? 4)} m`} />
        <Row label="Height source" value={massing?.height_source ?? 'Illustrative assumption'} />
      </dl>
      <p className="subtle">Occupancy and household count unavailable.</p>
      {selection.blockId && <button className="secondary" onClick={() => onSelect({ kind: 'block', id: selection.blockId! })}>Inspect containing block</button>}
    </section>;
  }

  const id = selection.id;
  const feature = study?.blocks.status === 'loaded' ? study.blocks.data.features.find((f) => f.properties?.block_id === id) : undefined;
  const properties = feature?.properties;
  const input = scenario?.blocks.find((block) => block.geometry_id === id || block.block_id === id);
  const item = plan?.schedule.find((entry) => (plan.block_details?.[entry.block_id]?.geometry_id ?? entry.block_id) === id);
  const details = item ? plan?.block_details?.[item.block_id] : undefined;
  const afterStart = item ? plan?.period_states[item.start_period] : undefined;
  const spatial = twin.byBlock.get(id);
  const validation = spatial?.layout?.validation;
  const homes = totalHousing(details?.existing_households ?? input?.existing_households);
  const coverage = properties?.building_coverage_ratio;
  return <section className="rail-section" aria-label="Selected redevelopment block">
    <div className="section-title"><h2>{blockName(id, orderedIds)}</h2><button className="quiet" onClick={() => onSelect(null)}>Clear</button></div>
    <p className="subtle block-id">{id}</p>
    <dl className="data-rows">
      <Row label="Block area" value={typeof properties?.area_m2 === 'number' ? `${number(properties.area_m2)} m²` : '—'} />
      <Row label="Detected footprints" value={typeof properties?.building_count === 'number' ? number(properties.building_count) : '—'} />
      <Row label="Built footprint coverage" value={typeof coverage === 'number' ? `${number(coverage * 100)}%` : '—'} />
      <Row label="Recorded land status" value={typeof properties?.land_status === 'string' ? properties.land_status.replaceAll('_', ' ') : '—'} />
      <Row label="Modelled households" value={number(homes)} />
      {item && <>
        <Row label="Configuration" value={item.configuration_id} />
        <Row label="Current phase" value={phases[phaseAt(item, period)]} />
        <Row label="Rehabilitation capacity" value={number(totalHousing(details?.rehab_capacity))} />
        <Row label="Configured height" value={details?.height_m ? `${number(details.height_m)} m` : '—'} />
        <Row label="Configured floor area" value={details?.gross_floor_area_m2 ? `${number(details.gross_floor_area_m2)} m²` : '—'} />
        {validation?.status === 'validated' && <>
          <Row label="Validated envelopes" value={number(spatial?.layout?.features.length)} />
          <Row label="Ground coverage" value={`${number(validation.coverage_percent)}%`} />
          <Row label="Floor area variance" value={`${number(validation.gfa_difference_m2)} m²`} />
        </>}
        <Row label="Committed expenditure" value={rupees(details?.construction_expenditure_inr)} />
        <Row label="Crews reserved" value={number(details?.crew_requirement)} />
        <Row label="Start → completion" value={`Month ${item.start_period * monthSize} → ${item.completion_period * monthSize}`} />
        <Row label="Cash after start period" value={rupees(afterStart?.cash_balance_inr)} />
        <Row label="Compatible homes vacant after start period" value={number(totalHousing(afterStart?.vacant_housing))} />
      </>}
    </dl>
    {spatial?.issue && <p className="notice negative">Concept layout unavailable. {spatial.issue}</p>}
    <p className="subtle">{input ? 'Model inputs are scenario assumptions. Map geometry is published source data.' : 'No model input is published for this block.'}</p>
  </section>;
}

export function PlanOverview(props: InspectorProps & { report: Report | null; sceneView: SceneView; onReport: () => void }) {
  const { plan, report, period, monthSize, study } = props;
  const state = plan?.period_states[period];
  const total = plan?.metrics.total_modelled_households;
  const accommodated = totalHousing(state?.displaced_households);
  const accommodatedByCategory = state?.displaced_households;
  const original = total != null && accommodated != null ? total - accommodated : undefined;
  const completed = totalHousing(state?.housing_capacity);
  const starter = totalHousing(plan?.period_states[0]?.housing_capacity);
  const built = starter !== undefined && completed !== undefined ? completed - starter : undefined;
  const previous = totalHousing(plan?.period_states[Math.max(0, period - 1)]?.housing_capacity);
  const delivered = completed !== undefined && previous !== undefined ? completed - previous : undefined;
  const crews = state && plan?.max_parallel_crews != null ? plan.max_parallel_crews - state.available_crews : undefined;
  const layouts = [...props.twin.byBlock.values()].flatMap((item) => item.layout?.validation.status === 'validated' ? [item.layout] : []);
  const unavailableLayouts = [...props.twin.byBlock.values()].filter((item) => item.issue).length;
  const configuredFloorArea = layouts.reduce((area, layout) => area + (layout.target_gfa_m2 ?? 0), 0);
  const proposedCapacity = layouts.reduce((homes, layout) => homes + (totalHousing(layout.rehab_capacity) ?? 0), 0);
  const heights = layouts.flatMap((layout) => layout.height_m ? [layout.height_m] : []);
  return (
    <aside className="rail right-rail" aria-label="Plan overview and block inspector">
      {props.selection && <Inspector {...props} />}
      <section className="rail-section">
        <div className="section-title"><h2>{plan?.parent_plan_id ? 'Revised plan' : 'Plan overview'}</h2>{plan && <span className="status-chip positive">Verified</span>}</div>
        {plan ? <>
          <dl className="plan-metrics">
            <div><dt>Modelled households</dt><dd>{number(total)}</dd></div>
            <div><dt>Construction cost</dt><dd>{rupees(plan.metrics.total_cost_inr)}</dd></div>
            <div><dt>Completion</dt><dd>{plan.metrics.makespan_periods * monthSize} mo</dd></div>
            <div><dt>Final cash</dt><dd>{rupees(plan.metrics.final_cash_balance_inr)}</dd></div>
          </dl>
          <p className="subtle">All modelled households are accounted for under the configured scenario.</p>
          <button className="text-action" onClick={props.onReport}>Read feasibility report</button>
        </> : <>
          <p className="subtle">The workspace will show housing, cash and construction for a verified schedule.</p>
          <dl className="data-rows">
            <Row label="Published blocks" value={study?.blocks.status === 'loaded' ? study.blocks.data.features.length : '—'} />
            <Row label="Detected footprints" value={study?.buildings.status === 'loaded' ? number(study.buildings.data.features.length) : '—'} />
            <Row label="Map source" value="Sentinel-2 + vector layers" />
          </dl>
        </>}
      </section>
      {plan && (layouts.length > 0 || unavailableLayouts > 0) && <section className="rail-section">
        <h2>Concept masterplan</h2>
        {props.sceneView === 'before' && <p className="subtle">Map shows existing buildings. The figures below describe the selected plan.</p>}
        <dl className="data-rows">
          <Row label="Planned envelopes" value={number(props.twin.byBuilding.size)} />
          <Row label="Proposed rehabilitation units" value={number(proposedCapacity)} />
          {heights.length > 0 && <Row label="Configured concept heights" value={`${number(Math.min(...heights))}–${number(Math.max(...heights))} m`} />}
          <Row label="Configured floor area" value={`${number(configuredFloorArea)} m²`} />
        </dl>
        {unavailableLayouts > 0 && <p className="subtle">{unavailableLayouts} scheduled blocks lack a validated envelope. The verified schedule still applies.</p>}
      </section>}
      {plan && state && <>
        <section className="rail-section">
          <div className="section-title"><h2>Housing at month {period * monthSize}</h2></div>
          {total != null && total > 0 && accommodated != null && <div className="housing-bar"
            role="img" aria-label={`${original} households in original housing, ${accommodated} relocated into compatible housing`}>
            <span style={{ width: `${100 - 100 * accommodated / total}%` }} /><span style={{ width: `${100 * accommodated / total}%` }} />
          </div>}
          <dl className="data-rows">
            <Row label="In original housing" value={number(original)} />
            <Row label="Relocated into compatible housing" value={number(accommodated)} />
            <Row label="Completed rehabilitation units" value={number(built)} />
            <Row label="Units opened this period" value={number(delivered)} />
          </dl>
          <h3>Rehabilitation demand by category</h3>
          <HousingRows value={accommodatedByCategory} />
          <h3>Vacant compatible units</h3>
          <HousingRows value={state.vacant_housing} />
          <p className="subtle">Housing is tracked by category across starter and completed units. Individual destinations are unavailable.</p>
        </section>
        <section className="rail-section">
          <CashChart plan={plan} period={period} />
          <dl className="data-rows">
            <Row label="Available capital" value={rupees(state.cash_balance_inr)} title={`${number(state.cash_balance_inr)} INR`} />
            <Row label="Committed this period" value={rupees(state.construction_expenditure_inr)} />
            <Row label="Revenue received this period" value={rupees(state.sale_revenue_inr)} />
            <Row label="Pending at this period" value={rupees(state.pending_revenue_inr)} />
            <Row label="Crews in use" value={number(crews)} />
            <Row label="Blocks completed this period" value={state.blocks_completed.length ? state.blocks_completed.map((id) => blockName(plan.block_details?.[id]?.geometry_id ?? id, props.orderedIds)).join(', ') : '—'} />
            <Row label="Initial capital" value={rupees(report?.financial_summary?.initial_capital_inr)} />
            <Row label="Minimum cash" value={rupees(plan.metrics.min_cash_balance_inr)} />
            <Row label="Total realized revenue" value={rupees(plan.metrics.realized_revenue_within_horizon_inr)} />
            <Row label="Pending beyond horizon" value={rupees(plan.metrics.pending_revenue_after_horizon_inr)} />
          </dl>
          <p className="subtle">Expenditure is committed at start. Revenue is credited after the scenario’s sale lag.</p>
        </section>
      </>}
      {USE_THREE_BUILDINGS && <section className="rail-section">
        <details className="source-details about-3d-panel">
          <summary>About the 3D model</summary>
          <p>Published datasets paired with deterministic procedural styling:</p>
          <table className="about-3d-table">
            <thead>
              <tr><th>Layer / attribute</th><th>Surveyed / Published</th></tr>
            </thead>
            <tbody>
              {ABOUT_3D_SURVEYED_DATA.map(([item, source]) => (
                <tr key={item}><td>{item}</td><td>{source}</td></tr>
              ))}
            </tbody>
          </table>
          <table className="about-3d-table">
            <thead>
              <tr><th>3D visualization</th><th>Procedural / Illustrative</th></tr>
            </thead>
            <tbody>
              {ABOUT_3D_ILLUSTRATIVE_DATA.map(([item, note]) => (
                <tr key={item}><td>{item}</td><td>{note}</td></tr>
              ))}
            </tbody>
          </table>
        </details>
      </section>}
    </aside>
  );
}

function checkLabel(id: string) {
  return id.replaceAll('_', ' ').replace(/^./, (first) => first.toUpperCase());
}

export function Feasibility({ report, diagnostics, failed }: { report: Report | null; diagnostics: Diagnostics | null; failed: string }) {
  return <section className="analysis-view">
    <header><h1>Computational Feasibility Report</h1>
      <p>Independent replay of the configured scenario.</p></header>
    {failed && <div className="notice negative">{failed}</div>}
    {diagnostics && <section className="analysis-sheet">
      <h2>Solver diagnostics</h2><p>{diagnostics.summary ?? 'Resource diagnostics unavailable.'}</p>
      <dl className="data-rows">
        <Row label={`Additional capital${diagnostics.capital_status === 'minimum' ? ' (minimum)' : ''}`} value={rupees(diagnostics.additional_initial_capital_inr)} />
        <Row label={`Additional starter units${diagnostics.starter_housing_status === 'minimum' ? ' (minimum)' : ''}`} value={number(totalHousing(diagnostics.additional_starter_housing))} />
      </dl>
    </section>}
    {report ? <section className="analysis-sheet">
      <div className="section-title"><h2>Constraint checks</h2><span className={`status-chip ${report.verdict === 'ACCEPTED' ? 'positive' : 'negative'}`}>
        {report.verdict === 'ACCEPTED' ? 'Passed independent replay' : 'Rejected'}
      </span></div>
      {report.checks.map((check) => <details key={check.check_id} className="check-row" open={check.passed ? undefined : true}>
        <summary><span>{checkLabel(check.check_id)}</span><span>{check.applicability === 'not_applicable' ? 'Not assessed' : check.passed ? 'Passed' : 'Failed'}</span></summary>
        <p>{check.explanation ?? check.message ?? 'No additional detail.'}</p>
        {!!check.periods?.length && <p>Periods involved · {check.periods.join(', ')}</p>}
        {!!check.block_ids?.length && <p>Blocks involved · {check.block_ids.join(', ')}</p>}
        {check.expected && <p>Expected · {check.expected}</p>}
        {check.actual && <p>Actual · {check.actual}</p>}
      </details>)}
      <p className="subtle">Verification establishes computational feasibility for these assumptions. Statutory approval, structural safety and resident consent require separate assessment.</p>
    </section> : !failed && <p className="notice">Run an optimization to populate this report.</p>}
  </section>;
}

export function Comparison({ original, revised, shockPeriod, orderedIds, onExplore }: {
  original: Plan | null; revised: Plan | null; shockPeriod: number; orderedIds: string[]; onExplore: (plan: Plan) => void;
}) {
  const moneyRow = (label: string, before: number, after: number) => [
    label, rupees(before), rupees(after), (after > before ? '+' : '') + rupees(after - before),
  ];
  const metrics = original && revised ? [
    moneyRow('Construction cost', original.metrics.total_cost_inr, revised.metrics.total_cost_inr),
    moneyRow('Final cash', original.metrics.final_cash_balance_inr, revised.metrics.final_cash_balance_inr),
    moneyRow('Minimum cash', original.metrics.min_cash_balance_inr, revised.metrics.min_cash_balance_inr),
    ['Completion', `${original.metrics.makespan_periods} periods`, `${revised.metrics.makespan_periods} periods`,
      `${revised.metrics.makespan_periods - original.metrics.makespan_periods} periods`],
    ['Independent replay', 'Passed', 'Passed', '—'],
  ] : [];
  const frozen = original?.schedule.filter((entry) => entry.start_period < shockPeriod).length;
  const affected = revised?.schedule.filter((entry) => entry.start_period >= shockPeriod) ?? [];

  return <section className="analysis-view">
    <header><h1>Compare scenarios</h1><p>Quantify the cost shock and see how greedy sequencing performs.</p></header>
    <section className="analysis-sheet">
      <h2>Construction cost shock</h2>
      {original && revised ? <>
        <p className="subtle">Costs rise by 25% at period {shockPeriod}. The replan preserves {frozen} earlier starts.</p>
        <table><thead><tr><th>Metric</th><th>Original</th><th>Revised</th><th>Change</th></tr></thead>
          <tbody>{metrics.map(([label, before, after, change]) => <tr key={label}><th scope="row">{label}</th><td>{before}</td><td>{after}</td><td>{change}</td></tr>)}</tbody>
        </table>
        <CashChart plan={revised} original={original} period={shockPeriod} />
        <details className="source-details affected-schedule">
          <summary>{affected.length} blocks subject to the cost increase</summary>
          <table><thead><tr><th scope="col">Block</th><th scope="col">Original start</th><th scope="col">Revised start</th><th scope="col">Revised expenditure</th></tr></thead>
            <tbody>{affected.map((entry) => {
              const details = revised.block_details?.[entry.block_id];
              const before = original.schedule.find((item) => item.block_id === entry.block_id);
              return <tr key={entry.block_id}>
                <th scope="row">{blockName(details?.geometry_id ?? entry.block_id, orderedIds)}</th>
                <td>{before?.start_period ?? '—'}</td><td>{entry.start_period}</td>
                <td>{rupees(details?.construction_expenditure_inr)}</td>
              </tr>;
            })}</tbody>
          </table>
        </details>
        <div className="button-row">
          <button className="secondary" onClick={() => onExplore(original)}>Explore original</button>
          <button className="primary" onClick={() => onExplore(revised)}>Explore revised</button>
        </div>
      </> : <p className="subtle">Run a cost shock on a verified plan to compare timings and cash flow.</p>}
    </section>
    <BenchmarkComparison />
  </section>;
}
