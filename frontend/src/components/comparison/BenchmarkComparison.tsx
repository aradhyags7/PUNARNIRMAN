import { useEffect, useState } from 'react';
import { api, type BenchmarkRow } from '../../services/api';
import { ProvenanceBadge } from '../common/ProvenanceBadge';

const FINANCIAL_FIXTURE_ID = 'TEST_FINANCE_001';
const money = new Intl.NumberFormat('en-IN');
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
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', textAlign: 'left' }}>
            <thead><tr>
              <th scope="col">Strategy</th><th scope="col">Outcome</th>
              <th scope="col">Replay</th><th scope="col">Periods</th><th scope="col">Final cash (INR)</th>
            </tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.algorithm}>
                  <th scope="row">{algorithms[row.algorithm] ?? row.algorithm}</th>
                  <td>{row.status.replaceAll('_', ' ')}</td>
                  <td>{row.verification_status === 'PASSED' ? 'Passed' : row.verification_status.replaceAll('_', ' ')}</td>
                  <td>{row.makespan_periods ?? '—'}</td>
                  <td>{row.final_cash_balance_inr === null ? '—' : money.format(row.final_cash_balance_inr)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
