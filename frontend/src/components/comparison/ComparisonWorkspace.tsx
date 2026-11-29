import type { PlanComparison } from '../../domain/comparison';
import { EmptyState } from '../common/EmptyState';
import { ProvenanceBadge } from '../common/ProvenanceBadge';
import {
  VerificationGate,
  type VerificationStatus,
} from '../common/VerificationGate';
import { formatComparisonDeltas } from './comparisonPresentation';

interface ComparisonWorkspaceProps {
  verificationStatus: VerificationStatus;
  activeJobId?: string | null;
  comparison?: PlanComparison | null;
}

export function ComparisonWorkspace({
  verificationStatus,
  activeJobId,
  comparison = null,
}: ComparisonWorkspaceProps) {
  const deltaRows = formatComparisonDeltas(comparison);
  const hasComparison = Boolean(comparison);

  return (
    <>
      <div className="workspace-header">
        <div>
          <span className="workspace-kicker">06 / SCENARIO COMPARISON</span>
          <h1>Side-by-Side Plan Comparison</h1>
          <p className="workspace-subtitle">
            Display supplied baseline and alternative plan comparison deltas
            with per-metric provenance.
          </p>
        </div>
        <div className="workspace-header-meta">
          {hasComparison ? (
            <span className="kpi-sub">
              Comparison {comparison?.comparisonId}
            </span>
          ) : null}
          <ProvenanceBadge
            kind="unavailable"
            label={
              hasComparison
                ? 'Overall provenance unavailable'
                : 'Comparison data unavailable'
            }
          />
        </div>
      </div>

      <section className="panel" aria-label="Plan verification status">
        <VerificationGate
          status={verificationStatus}
          title={activeJobId ? `Job ${activeJobId}` : 'No verified plans loaded'}
          message={
            verificationStatus === 'unavailable'
              ? 'Scenario comparison results require verified PlanResult and VerificationReport outputs from the backend.'
              : undefined
          }
        />
      </section>

      <section className="kpi-grid" aria-label="Comparison summary">
        <div className="kpi-card">
          <div className="kpi-head">
            <span className="kpi-label">Baseline Plan</span>
            <span className="kpi-sub">
              {hasComparison ? 'Referenced ID' : 'Unavailable'}
            </span>
          </div>
          <div className="kpi-value">
            {hasComparison ? comparison?.baselinePlanId : '—'}
          </div>
          <div className="kpi-sub">
            {hasComparison
              ? 'Baseline plan identifier'
              : 'Awaiting verified baseline plan'}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-head">
            <span className="kpi-label">Alternative / Shock Run</span>
            <span className="kpi-sub">
              {hasComparison ? 'Referenced ID' : 'Unavailable'}
            </span>
          </div>
          <div className="kpi-value">
            {hasComparison ? comparison?.alternativePlanId : '—'}
          </div>
          <div className="kpi-sub">
            {hasComparison
              ? 'Alternative plan identifier'
              : 'Awaiting verified comparison plan'}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-head">
            <span className="kpi-label">Supplied Deltas</span>
            <ProvenanceBadge kind="unavailable" label="Unverified" />
          </div>
          <div className="kpi-value">
            {hasComparison ? String(deltaRows.length) : '—'}
          </div>
          <div className="kpi-sub">
            {hasComparison
              ? `${deltaRows.length} delta entr${deltaRows.length === 1 ? 'y' : 'ies'} supplied`
              : 'Requires two verified runs'}
          </div>
        </div>
      </section>

      <section className="panel" aria-label="Scenario comparison matrix">
        <div className="panel-head">
          <h2>Comparison Deltas</h2>
          {deltaRows.length > 0 ? (
            <span className="kpi-sub">
              {deltaRows.length} metric{deltaRows.length === 1 ? '' : 's'}
            </span>
          ) : (
            <ProvenanceBadge kind="unavailable" />
          )}
        </div>
        {deltaRows.length > 0 ? (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th scope="col" style={{ textAlign: 'left', padding: '8px' }}>
                    Metric
                  </th>
                  <th scope="col" style={{ textAlign: 'left', padding: '8px' }}>
                    Delta Value
                  </th>
                  <th scope="col" style={{ textAlign: 'left', padding: '8px' }}>
                    Evidence
                  </th>
                  <th scope="col" style={{ textAlign: 'left', padding: '8px' }}>
                    Provenance Metadata
                  </th>
                </tr>
              </thead>
              <tbody>
                {deltaRows.map((row) => (
                  <tr key={row.metricKey}>
                    <th scope="row" style={{ textAlign: 'left', padding: '8px' }}>
                      {row.metricKey}
                    </th>
                    <td style={{ padding: '8px' }}>
                      <span>{row.metric.displayValue}</span>
                      {row.metric.unit ? <span> {row.metric.unit}</span> : null}
                    </td>
                    <td style={{ padding: '8px' }}>
                      <ProvenanceBadge
                        kind={row.metric.badge.kind}
                        label={row.metric.badge.label}
                      />
                    </td>
                    <td style={{ padding: '8px' }}>
                      {row.metric.metadataLines.length > 0 ? (
                        <div className="kpi-sub">
                          {row.metric.metadataLines.map((line, idx) => (
                            <div key={idx}>{line}</div>
                          ))}
                        </div>
                      ) : (
                        <span className="kpi-sub">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            title="No comparison deltas available"
            description="No baseline and alternative plan comparison data is currently loaded."
            badge={<ProvenanceBadge kind="unavailable" />}
          />
        )}
      </section>
    </>
  );
}
