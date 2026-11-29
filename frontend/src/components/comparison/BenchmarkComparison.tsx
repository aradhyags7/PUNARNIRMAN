import { useEffect, useState } from 'react';
import { api, type BenchmarkRow } from '../../services/api';
import { ProvenanceBadge } from '../common/ProvenanceBadge';
import { number, rupees } from '../../workspace/model';

const FINANCIAL_FIXTURE_ID = 'TEST_FINANCE_001';
const algorithms: Record<string, string> = {
  cp_sat: 'CP-SAT optimizer',
  B1_smallest_occupied_first: 'Smallest occupied block first',
  B2_largest_net_capacity_first: 'Largest housing gain first',
  B3_lowest_cost_first: 'Lowest cost first',
  B4_earliest_completion_first: 'Earliest completion first',
};

export function BenchmarkComparison() {
  const [rows, setRows] = useState<BenchmarkRow[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  useEffect(() => {
    let live = true;
    api.benchmarks().then(({ results }) => {
      if (!live) return;
      const selected = results.filter((row) => row.instance_id === FINANCIAL_FIXTURE_ID);
      setRows(selected);
      setStatus(selected.length ? 'ready' : 'unavailable');
    }).catch(() => { if (live) setStatus('unavailable'); });
    return () => { live = false; };
  }, []);

  return (
    <section className="panel" aria-label="Financial deadlock benchmark">
      <div className="panel-head">
        <h2>Financial deadlock benchmark</h2>
        <ProvenanceBadge kind="synthetic" />
      </div>
      {status !== 'ready' ? (
        <p>{status === 'loading' ? 'Loading published benchmark results…' : 'Published benchmark results are unavailable.'}</p>
      ) : (
        <div className="table-scroll">
          <p>Executed experiments on the same cash-constrained fixture. Crew utilization is measured through completion.</p>
          <table>
            <thead><tr>
              <th scope="col">Strategy</th><th scope="col">Outcome</th>
              <th scope="col">Replay</th><th scope="col">Periods</th><th scope="col">Cost</th>
              <th scope="col">Minimum cash</th><th scope="col">Final cash</th>
              <th scope="col">Housing fit</th><th scope="col">Crew utilization</th>
              <th scope="col">Livelihood penalty</th><th scope="col">Runtime (ms)</th>
            </tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.algorithm}>
                  <th scope="row">{algorithms[row.algorithm] ?? row.algorithm}</th>
                  <td>{row.status.replaceAll('_', ' ')}{row.failure_reason && <small className="benchmark-reason">{row.failure_reason}</small>}</td>
                  <td>{row.verification_status === 'PASSED' ? 'Passed' : row.verification_status.replaceAll('_', ' ')}</td>
                  <td>{row.makespan_periods ?? '—'}</td>
                  <td>{rupees(row.total_cost_inr)}</td>
                  <td>{rupees(row.min_cash_balance_inr)}</td>
                  <td>{rupees(row.final_cash_balance_inr)}</td>
                  <td>{row.housing_compatibility_passed == null ? '—' : row.housing_compatibility_passed ? 'Passed' : 'Failed'}</td>
                  <td>{row.crew_utilization_percent == null ? '—' : number(row.crew_utilization_percent) + '%'}</td>
                  <td>{number(row.livelihood_penalty)}</td>
                  <td>{number(row.runtime_ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
