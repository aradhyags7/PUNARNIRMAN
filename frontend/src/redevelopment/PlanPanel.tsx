import { number, rupees } from '../workspace/model';
import { total, type Plan, type Project, type ReviewSummary } from './contracts';

function CashGraph({ plan, period }: { plan: Plan; period: number }) {
  const data = plan.verification.periods;
  const high = Math.max(1, ...data.map(state => state.cash_inr));
  const xy = (index: number) => [12 + 276 * index / Math.max(1, data.length - 1), 85 - 68 * data[index].cash_inr / high];
  const [x, y] = xy(period);
  return <figure className="p2-cash"><figcaption>Available cash by period</figcaption>
    <svg viewBox="0 0 300 100" role="img" aria-label="Independently verified cash balance and zero line">
      <path d="M12 85 H288" stroke="#9ea8a0" strokeDasharray="4 4" />
      <polyline points={data.map((_, i) => xy(i).join(',')).join(' ')} fill="none" stroke="#31735f" strokeWidth="2" />
      <circle cx={x} cy={y} r="4" fill="#31735f" stroke="white" />
      <text x="14" y="97" fontSize="10" fill="#54635a">₹0</text>
    </svg>
  </figure>;
}

function summaries(report: ReviewSummary) {
  return [rupees(report.total_expenditure_inr), number(report.completion_period), number(report.peak_transit),
    number(report.household_months), rupees(report.minimum_cash_inr), `${number(report.crew_utilization_percent)}%`];
}

export function PlanPanel({ plan, project, period, section }: { plan: Plan; project: Project; period: number; section: 'phase' | 'finance' | 'report' | 'compare' }) {
  const state = plan.verification.periods[period];
  const { verification } = plan;
  const occupied = total(state.transit_households);
  const capacity = total(state.transit_capacity);
  if (section === 'report') return <section className="p2-section">
    <div className="p2-section-caption"><h2>Independent replay</h2><span className="p2-pill">Accepted</span></div>
    <p>Model 2.0 · project revision {plan.project_version} · {number(plan.verification.periods.length)} recorded states</p>
    <dl className="p2-kv">{Object.entries(verification.checks).map(([key, value]) =>
      <div key={key}><dt>{key.replaceAll('_', ' ')}</dt><dd>{value.replaceAll('_', ' ')}</dd></div>)}</dl>
  </section>;
  if (section === 'compare') {
    const baseline = plan.baseline?.verification;
    const current = summaries(verification);
    const bench = baseline ? summaries(baseline) : [];
    return <section className="p2-section"><h2>Schedule comparison</h2>
      <p>Equivalent project inputs and constraints. The baseline starts the smallest occupied blocks first and waits for return before the next move.</p>
      {plan.baseline ? <table className="p2-compare"><thead><tr><th>Metric</th><th>Joint</th><th>Sequential</th></tr></thead>
        <tbody>{['Expenditure', 'Periods', 'Peak transit', 'Household-months', 'Minimum cash', 'Crew utilization'].map((label, i) =>
          <tr key={label}><th scope="row">{label}</th><td>{current[i]}</td><td>{bench[i] ?? '—'}</td></tr>)}
          <tr><th>Solver status</th><td>{plan.solver.status}</td><td>{plan.baseline.status}</td></tr>
          <tr><th>Independent replay</th><td>Accepted</td><td>{baseline ? baseline.accepted ? 'Accepted' : 'Rejected' : '—'}</td></tr>
        </tbody></table> : <p>Open the original plan to review its baseline.</p>}
    </section>;
  }
  if (section === 'finance') {
    const costs: Record<string, number> = {};
    for (const day of verification.periods) for (const [key, amount] of Object.entries(day.expenditure)) costs[key] = (costs[key] ?? 0) + amount;
    return <section className="p2-section"><h2>Financial replay</h2>
      <CashGraph plan={plan} period={period} />
      <dl className="p2-kv">
        <div><dt>Opening capital</dt><dd>{rupees(verification.periods[0].opening_cash_inr)}</dd></div>
        <div><dt>Minimum cash</dt><dd>{rupees(verification.minimum_cash_inr)}</dd></div>
        <div><dt>Realized revenue</dt><dd>{rupees(verification.realized_revenue_inr)}</dd></div>
        <div><dt>Pending revenue</dt><dd>{rupees(verification.pending_revenue_inr)}</dd></div>
        {Object.entries(costs).map(([name, value]) => <div key={name}><dt>{name.replaceAll('_', ' ')}</dt><dd>{rupees(value)}</dd></div>)}
      </dl>
    </section>;
  }
  return <section className="p2-section">
    <div className="p2-section-caption"><h2>Period {period}</h2><span className="p2-pill">Verified</span></div>
    <dl className="p2-kv">
      <div><dt>Original housing</dt><dd>{number(total(state.original_households))}</dd></div>
      <div><dt>In transit</dt><dd>{occupied} / {capacity}</dd></div>
      <div><dt>Returned permanently</dt><dd>{number(total(state.permanent_households))}</dd></div>
      <div><dt>Transit facility</dt><dd>{state.facility_state}</dd></div>
      <div><dt>Construction crews</dt><dd>{state.active_crews} / {project.prepared?.scenario.crews ?? '—'}</dd></div>
      <div><dt>Closing cash</dt><dd>{rupees(state.cash_inr)}</dd></div>
      <div><dt>Total expenditure</dt><dd>{rupees(verification.total_expenditure_inr)}</dd></div>
    </dl>
    {state.relocations.concat(state.returns).length > 0 && <div className="p2-events">
      {state.relocations.map(move => <p key={'m' + move.block_id}>{move.block_id} → {move.site_id} · {total(move.households)} households</p>)}
      {state.returns.map(move => <p key={'r' + move.block_id}>{move.site_id} → {move.block_id} · {total(move.households)} households</p>)}
      <small>Lines show aggregate assignments across the map.</small>
    </div>}
    <p>Final return at month {verification.completion_period * (project.prepared?.scenario.period_months ?? 6)}.</p>
  </section>;
}
