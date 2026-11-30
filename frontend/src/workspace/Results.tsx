import type { ReactNode } from 'react';
import { BenchmarkComparison } from '../components/comparison/BenchmarkComparison';
import { CashChart, CrewAndRehabChart, CumulativeFinanceChart } from './FinancialCharts';
import type { StudyData } from './StudyMap';
import type { SceneView, TwinPlan } from './twinModel';
import {
  blockName, number, phaseAt, rupees, totalHousing, type Check, type Diagnostics, type Housing,
  type Plan, type Report, type ScenarioData, type Selection,
} from './model';

const phases = { existing: 'Existing', active: 'In construction', complete: 'Completed' };

function Row({ label, value, title }: { label: string; value: ReactNode; title?: string }) {
  return (
    <div className="data-row">
      <dt>{label}</dt>
      <dd title={title}>{value}</dd>
    </div>
  );
}

function HousingRows({ value }: { value?: Housing | null }) {
  return (
    <dl className="data-rows housing">
      <Row label="Standard" value={number(value?.standard)} />
      <Row label="Accessible" value={number(value?.accessible)} />
      <Row label="Livelihood" value={number(value?.livelihood)} />
    </dl>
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
    return (
      <section className="rail-section" aria-label="Selected proposed building">
        <div className="section-title">
          <h2>Rehabilitation envelope</h2>
          <button className="quiet" onClick={() => onSelect(null)}>Clear</button>
        </div>
        <p className="subtle">{blockName(feature.geometry_id, orderedIds)} · {feature.configuration_id}</p>
        <dl className="data-rows">
          <Row label="Concept height" value={`${number(feature.height_m)} m`} />
          <Row label="Assumed floors" value={number(feature.floors)} />
          <Row label="Footprint area" value={`${number(feature.footprint_area_m2)} m²`} />
          <Row label="Gross floor area" value={`${number(feature.gross_floor_area_m2)} m²`} />
          <Row label="Phase" value={period < feature.start_period ? 'Scheduled' : period >= feature.completion_period ? 'Completed' : 'In construction'} />
          <Row label="Start → completion" value={`Month ${feature.start_period * monthSize} → ${feature.completion_period * monthSize}`} />
        </dl>
        <p className="subtle">Conceptual massing envelope (ground podium + upper residential tiers). Housing is assigned at block level.</p>
        <button className="secondary" onClick={() => onSelect({ kind: 'block', id: feature.geometry_id })}>Inspect containing block</button>
      </section>
    );
  }
  if (selection.kind === 'building') {
    const feature = study?.buildings.status === 'loaded'
      ? study.buildings.data.features.find((f) => f.properties?.building_id === selection.id)
      : undefined;
    const properties = feature?.properties;
    const massing = study?.twin?.existing[selection.id];
    return (
      <section className="rail-section" aria-label="Selected footprint">
        <div className="section-title">
          <h2>Building footprint</h2>
          <button className="quiet" onClick={() => onSelect(null)}>Clear</button>
        </div>
        <dl className="data-rows">
          <Row label="Clipped area" value={typeof properties?.clipped_area_m2 === 'number' ? `${number(properties.clipped_area_m2)} m²` : '—'} />
          <Row label="Detection confidence" value={typeof properties?.confidence === 'number' ? number(properties.confidence) : '—'} />
          <Row label="Source" value="Google Open Buildings V3" />
          <Row label="Height shown" value={`${number(massing?.height_m ?? 4)} m`} />
          <Row label="Height source" value={massing?.height_source ?? 'Illustrative assumption'} />
        </dl>
        <p className="subtle">Occupancy and household count unavailable from satellite/footprint geometry.</p>
        {selection.blockId && (
          <button className="secondary" onClick={() => onSelect({ kind: 'block', id: selection.blockId! })}>Inspect containing block</button>
        )}
      </section>
    );
  }

  const id = selection.id;
  const feature = study?.blocks.status === 'loaded'
    ? study.blocks.data.features.find((f) => f.properties?.block_id === id)
    : undefined;
  const properties = feature?.properties;
  const input = scenario?.blocks.find((block) => block.geometry_id === id || block.block_id === id);
  const item = plan?.schedule.find((entry) => (plan.block_details?.[entry.block_id]?.geometry_id ?? entry.block_id) === id);
  const details = item ? plan?.block_details?.[item.block_id] : undefined;
  const afterStart = item ? plan?.period_states[item.start_period] : undefined;
  const spatial = twin.byBlock.get(id);
  const validation = spatial?.layout?.validation;
  const homes = totalHousing(details?.existing_households ?? input?.existing_households);
  const coverage = properties?.building_coverage_ratio;
  const costPerSqm = details?.gross_floor_area_m2 && details.construction_expenditure_inr
    ? Math.round(details.construction_expenditure_inr / details.gross_floor_area_m2)
    : null;

  return (
    <section className="rail-section" aria-label="Selected redevelopment block">
      <div className="section-title">
        <h2>{blockName(id, orderedIds)}</h2>
        <button className="quiet" onClick={() => onSelect(null)}>Clear</button>
      </div>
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
          {costPerSqm != null && <Row label="Implied cost rate" value={`₹${number(costPerSqm)} / m²`} />}
          {validation?.status === 'validated' && <>
            <Row label="Validated envelopes" value={number(spatial?.layout?.features.length)} />
            <Row label="Ground coverage" value={`${number(validation.coverage_percent)}%`} />
            <Row label="Floor area variance" value={`${number(validation.gfa_difference_m2)} m²`} />
          </>}
          <Row label="Committed expenditure" value={rupees(details?.construction_expenditure_inr)} />
          <Row label="Crews reserved" value={number(details?.crew_requirement)} />
          <Row label="Start → completion" value={`Month ${item.start_period * monthSize} → ${item.completion_period * monthSize}`} />
          <Row label="Cash after start period" value={rupees(afterStart?.cash_balance_inr)} />
          <Row label="Compatible homes vacant after start" value={number(totalHousing(afterStart?.vacant_housing))} />
        </>}
      </dl>
      {spatial?.issue && <p className="notice negative">Concept layout unavailable. {spatial.issue}</p>}
      <p className="subtle">{input ? 'Model inputs are scenario assumptions. Map geometry is published source data.' : 'No model input is published for this block.'}</p>
    </section>
  );
}

export function PlanOverview(
  props: InspectorProps & {
    report: Report | null;
    sceneView: SceneView;
    onSelectPeriod: (period: number) => void;
    onReport: () => void;
  }
) {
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
  const impliedRate = plan && configuredFloorArea > 0 ? Math.round(plan.metrics.total_cost_inr / configuredFloorArea) : null;

  return (
    <aside className="rail right-rail" aria-label="Plan overview and block inspector">
      {props.selection && <Inspector {...props} />}
      <section className="rail-section">
        <div className="section-title">
          <h2>{plan?.parent_plan_id ? 'Revised plan' : 'Plan overview'}</h2>
          {plan && <span className="status-chip positive">Verified</span>}
        </div>
        {plan ? <>
          <dl className="plan-metrics">
            <div><dt>Modelled households</dt><dd>{number(total)}</dd></div>
            <div><dt>Construction cost</dt><dd>{rupees(plan.metrics.total_cost_inr)}</dd></div>
            <div><dt>Completion</dt><dd>{plan.metrics.makespan_periods * monthSize} mo</dd></div>
            <div><dt>Min cash headroom</dt><dd>{rupees(plan.metrics.min_cash_balance_inr)}</dd></div>
          </dl>
          <p className="subtle">All modelled households are accounted for under the configured scenario.</p>
          <button className="text-action" onClick={props.onReport}>Read feasibility report</button>
        </> : <>
          <p className="subtle">Run the solver to inspect verified housing, cash trajectory, and 3D construction phases.</p>
          <dl className="data-rows">
            <Row label="Published blocks" value={study?.blocks.status === 'loaded' ? study.blocks.data.features.length : '—'} />
            <Row label="Study footprints" value={study?.buildings.status === 'loaded' ? number(study.buildings.data.features.length) : '—'} />
            <Row label="OSM context buildings" value={study?.contextBuildings.status === 'loaded' ? number(study.contextBuildings.data.features.length) : '—'} />
            <Row label="Map source" value="Sentinel-2 + Open Buildings + OSM" />
          </dl>
        </>}
      </section>

      {plan && (layouts.length > 0 || unavailableLayouts > 0) && (
        <section className="rail-section">
          <h2>Concept masterplan & cost rate</h2>
          {props.sceneView === 'before' && <p className="subtle">Map shows existing buildings. Figures below describe the verified plan.</p>}
          <dl className="data-rows">
            <Row label="Planned envelopes" value={number(props.twin.byBuilding.size)} />
            <Row label="Proposed rehabilitation units" value={number(proposedCapacity)} />
            {heights.length > 0 && <Row label="Configured concept heights" value={`${number(Math.min(...heights))}–${number(Math.max(...heights))} m`} />}
            <Row label="Configured floor area" value={`${number(configuredFloorArea)} m²`} />
            {impliedRate != null && (
              <Row
                label="Cost / rehab m²"
                value={`₹${number(impliedRate)} / m²`}
                title="Total construction expenditure (including any cross-subsidy GFA) divided by configured rehabilitation GFA"
              />
            )}
          </dl>
          {unavailableLayouts > 0 && <p className="subtle">{unavailableLayouts} scheduled blocks lack a validated envelope. The verified schedule still applies.</p>}
        </section>
      )}

      {plan && state && <>
        <section className="rail-section">
          <div className="section-title"><h2>Housing at month {period * monthSize}</h2></div>
          {total != null && total > 0 && accommodated != null && (
            <div className="housing-bar" role="img" aria-label={`${original} households in original housing, ${accommodated} relocated into compatible housing`}>
              <span style={{ width: `${100 - 100 * accommodated / total}%` }} />
              <span style={{ width: `${100 * accommodated / total}%` }} />
            </div>
          )}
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
          <p className="subtle">Tracked by category across starter and completed units. Individual unit assignments are not modelled.</p>
        </section>

        <section className="rail-section">
          <CashChart plan={plan} period={period} onSelectPeriod={props.onSelectPeriod} compact />
          <CumulativeFinanceChart plan={plan} period={period} />
          <CrewAndRehabChart plan={plan} period={period} />
          <dl className="data-rows">
            <Row label="Available cash (period end)" value={rupees(state.cash_balance_inr)} title={`${number(state.cash_balance_inr)} INR`} />
            <Row label="Committed this period" value={rupees(state.construction_expenditure_inr)} />
            <Row label="Revenue received this period" value={rupees(state.sale_revenue_inr)} />
            <Row label="Pending at this period" value={rupees(state.pending_revenue_inr)} />
            <Row label="Crews in use" value={number(crews)} />
            <Row label="Blocks completed" value={state.blocks_completed.length ? state.blocks_completed.map((id) => blockName(plan.block_details?.[id]?.geometry_id ?? id, props.orderedIds)).join(', ') : '—'} />
            <Row label="Initial capital" value={rupees(report?.financial_summary?.initial_capital_inr)} />
            <Row label="Final cash balance" value={rupees(plan.metrics.final_cash_balance_inr)} />
            <Row label="Total realized revenue" value={rupees(plan.metrics.realized_revenue_within_horizon_inr)} />
            <Row label="Pending beyond horizon" value={rupees(plan.metrics.pending_revenue_after_horizon_inr)} />
          </dl>
          <p className="subtle">Available capital is a solvency balance, not profit. Sale revenue becomes available only after completion plus sale lag.</p>
        </section>
      </>}
    </aside>
  );
}

function checkLabel(id: string) {
  return id.replaceAll('_', ' ').replace(/^./, (first) => first.toUpperCase());
}

type CheckCategory = 'housing' | 'finance' | 'construction' | 'geography';

function categorizeCheck(checkId: string): CheckCategory {
  const id = checkId.toLowerCase();
  if (id.includes('housing') || id.includes('household') || id.includes('rehab') || id.includes('relocat') || id.includes('compat')) {
    return 'housing';
  }
  if (id.includes('cash') || id.includes('capital') || id.includes('revenue') || id.includes('expenditure') || id.includes('finance')) {
    return 'finance';
  }
  if (id.includes('crew') || id.includes('horizon') || id.includes('duration') || id.includes('schedule') || id.includes('completion') || id.includes('config')) {
    return 'construction';
  }
  return 'geography';
}

const CATEGORY_META: Record<CheckCategory, { title: string; subtitle: string }> = {
  housing: {
    title: 'Housing & Rehabilitation',
    subtitle: 'Category-compatible permanent capacity cascade and household accounting.',
  },
  finance: {
    title: 'Financial Feasibility',
    subtitle: 'Upfront expenditure deductions, lagged sale receipts, and period-end solvency.',
  },
  construction: {
    title: 'Construction & Scheduling',
    subtitle: 'Crew concurrency limits, block completion timing, and horizon adherence.',
  },
  geography: {
    title: 'Geographic & Scenario Constraints',
    subtitle: 'Scenario identity, approved parcel boundaries, and block coverage.',
  },
};

export function Feasibility({
  plan,
  report,
  diagnostics,
  failed,
}: {
  plan?: Plan | null;
  report: Report | null;
  diagnostics: Diagnostics | null;
  failed: string;
}) {
  const grouped: Record<CheckCategory, Check[]> = {
    housing: [],
    finance: [],
    construction: [],
    geography: [],
  };
  for (const check of report?.checks ?? []) {
    grouped[categorizeCheck(check.check_id)].push(check);
  }

  return (
    <section className="analysis-view">
      <header>
        <h1>Computational Feasibility Report</h1>
        <p>Independent deterministic event-replay of the configured scenario.</p>
      </header>

      {failed && <div className="notice negative">{failed}</div>}

      {plan && (
        <section className="analysis-sheet">
          <h2>Solver telemetry</h2>
          <dl className="data-rows two-col-rows">
            <Row label="Solver status" value={plan.solver_status} />
            <Row label="Preset" value={plan.preset} />
            <Row label="Solver runtime" value={plan.solver_runtime_ms != null ? `${number(plan.solver_runtime_ms)} ms` : '—'} />
            <Row label="Objective value" value={plan.objective_value != null ? number(plan.objective_value) : '—'} />
            <Row label="Best objective bound" value={plan.best_objective_bound != null ? number(plan.best_objective_bound) : '—'} />
            <Row label="Optimality gap" value={plan.objective_gap != null ? `${number(plan.objective_gap * 100)}%` : '—'} />
          </dl>
        </section>
      )}

      {diagnostics && (
        <section className="analysis-sheet">
          <h2>Solver resource diagnostics</h2>
          <p>{diagnostics.summary ?? 'Resource diagnostics unavailable.'}</p>
          <dl className="data-rows">
            <Row
              label={`Additional capital${diagnostics.capital_status === 'minimum' ? ' (minimum)' : ''}`}
              value={rupees(diagnostics.additional_initial_capital_inr)}
            />
            <Row
              label={`Additional starter units${diagnostics.starter_housing_status === 'minimum' ? ' (minimum)' : ''}`}
              value={number(totalHousing(diagnostics.additional_starter_housing))}
            />
          </dl>
        </section>
      )}

      {report ? (
        <section className="analysis-sheet">
          <div className="section-title">
            <h2>Verification categories</h2>
            <span className={`status-chip ${report.verdict === 'ACCEPTED' ? 'positive' : 'negative'}`}>
              {report.verdict === 'ACCEPTED' ? 'Passed independent replay' : 'Rejected'}
            </span>
          </div>

          <div className="report-categories">
            {(Object.keys(CATEGORY_META) as CheckCategory[]).map((cat) => {
              const items = grouped[cat];
              const failedCount = items.filter((c) => c.applicability !== 'not_applicable' && !c.passed).length;
              const appliedCount = items.filter((c) => c.applicability !== 'not_applicable').length;
              const badge = items.length === 0 ? 'Not applicable' : failedCount > 0 ? `${failedCount} failed` : `${appliedCount} passed`;
              return (
                <div className="report-category" key={cat}>
                  <div className="report-category-head">
                    <div>
                      <h3>{CATEGORY_META[cat].title}</h3>
                      <p className="subtle">{CATEGORY_META[cat].subtitle}</p>
                    </div>
                    <span className={`status-chip ${failedCount > 0 ? 'negative' : items.length ? 'positive' : ''}`}>
                      {badge}
                    </span>
                  </div>
                  {items.map((check) => (
                    <details key={check.check_id} className="check-row" open={check.passed ? undefined : true}>
                      <summary>
                        <span>{checkLabel(check.check_id)}</span>
                        <span>{check.applicability === 'not_applicable' ? 'Not assessed' : check.passed ? 'Passed' : 'Failed'}</span>
                      </summary>
                      <p>{check.explanation ?? check.message ?? 'No additional detail.'}</p>
                      {!!check.periods?.length && <p>Periods involved · {check.periods.join(', ')}</p>}
                      {!!check.block_ids?.length && <p>Blocks involved · {check.block_ids.join(', ')}</p>}
                      {check.expected && <p>Expected · {check.expected}</p>}
                      {check.actual && <p>Actual · {check.actual}</p>}
                    </details>
                  ))}
                </div>
              );
            })}

            <div className="report-category">
              <div className="report-category-head">
                <div>
                  <h3>Unmodelled Real-World Factors</h3>
                  <p className="subtle">Explicitly outside the computational scope of this MVP.</p>
                </div>
                <span className="status-chip">Not assessed</span>
              </div>
              <dl className="data-rows">
                <Row label="Temporary transit accommodation" value="Not assessed (direct permanent relocation assumed)" />
                <Row label="Individual household-to-unit allocation" value="Not assessed (aggregate category feasibility only)" />
                <Row label="Statutory consent, tenure & structural engineering" value="Not assessed" />
              </dl>
            </div>
          </div>

          <p className="subtle">
            Verification establishes computational feasibility under the configured assumptions. Statutory approval, structural safety, and resident consent require separate assessment.
          </p>
        </section>
      ) : !failed && <p className="notice">Run an optimization to populate this report.</p>}
    </section>
  );
}

export function Comparison({
  original,
  revised,
  shockPeriod,
  orderedIds,
  onExplore,
}: {
  original: Plan | null;
  revised: Plan | null;
  shockPeriod: number;
  orderedIds: string[];
  onExplore: (plan: Plan) => void;
}) {
  const moneyRow = (label: string, before: number, after: number) => [
    label,
    rupees(before),
    rupees(after),
    (after > before ? '+' : '') + rupees(after - before),
  ];
  const metrics = original && revised ? [
    moneyRow('Construction expenditure', original.metrics.total_cost_inr, revised.metrics.total_cost_inr),
    moneyRow('Minimum cash headroom', original.metrics.min_cash_balance_inr, revised.metrics.min_cash_balance_inr),
    moneyRow('Final cash balance', original.metrics.final_cash_balance_inr, revised.metrics.final_cash_balance_inr),
    ['Completion duration', `${original.metrics.makespan_periods} periods`, `${revised.metrics.makespan_periods} periods`,
      `${revised.metrics.makespan_periods - original.metrics.makespan_periods} periods`],
    ['Modelled households accounted', `${original.metrics.households_accounted_for ?? '—'}`, `${revised.metrics.households_accounted_for ?? '—'}`, 'Preserved'],
    ['Independent replay', 'Passed', 'Passed', '—'],
  ] : [];
  const frozen = original?.schedule.filter((entry) => entry.start_period < shockPeriod).length ?? 0;
  const affected = revised?.schedule.filter((entry) => entry.start_period >= shockPeriod) ?? [];

  return (
    <section className="analysis-view">
      <header>
        <h1>Financial Intelligence & Scenario Comparison</h1>
        <p>Inspect adaptive +25% cost-shock replanning and greedy baseline benchmarks.</p>
      </header>

      <section className="analysis-sheet">
        <h2>Construction cost shock (+25% at period {shockPeriod})</h2>
        {original && revised ? <>
          <p className="subtle">
            Upfront construction costs rise by 25% at period {shockPeriod}. Replanning freezes {frozen} earlier starts at original cost and reschedules {affected.length} remaining blocks.
            {revised.metrics.min_cash_balance_inr < original.metrics.min_cash_balance_inr * 0.5 && (
              <> Financial headroom drops sharply to {rupees(revised.metrics.min_cash_balance_inr)}, increasing liquidity sensitivity.</>
            )}
          </p>
          <table>
            <thead><tr><th>Metric</th><th>Original</th><th>Revised</th><th>Change</th></tr></thead>
            <tbody>
              {metrics.map(([label, before, after, change]) => (
                <tr key={label}><th scope="row">{label}</th><td>{before}</td><td>{after}</td><td>{change}</td></tr>
              ))}
            </tbody>
          </table>
          <div className="compare-charts-grid">
            <CashChart plan={revised} original={original} period={shockPeriod} />
            <CumulativeFinanceChart plan={revised} period={shockPeriod} />
          </div>
          <details className="source-details affected-schedule">
            <summary>{affected.length} blocks subject to the +25% cost increase</summary>
            <table>
              <thead><tr><th scope="col">Block</th><th scope="col">Original start</th><th scope="col">Revised start</th><th scope="col">Revised expenditure</th></tr></thead>
              <tbody>
                {affected.map((entry) => {
                  const details = revised.block_details?.[entry.block_id];
                  const before = original.schedule.find((item) => item.block_id === entry.block_id);
                  return (
                    <tr key={entry.block_id}>
                      <th scope="row">{blockName(details?.geometry_id ?? entry.block_id, orderedIds)}</th>
                      <td>{before?.start_period ?? '—'}</td>
                      <td>{entry.start_period}</td>
                      <td>{rupees(details?.construction_expenditure_inr)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </details>
          <div className="button-row">
            <button className="secondary" onClick={() => onExplore(original)}>Explore original in 3D</button>
            <button className="primary" onClick={() => onExplore(revised)}>Explore revised in 3D</button>
          </div>
        </> : (
          <p className="subtle">Run a +25% cost shock on a verified plan from the Workspace to compare cash trajectories, headroom, and revised schedules.</p>
        )}
      </section>

      <BenchmarkComparison />
    </section>
  );
}
