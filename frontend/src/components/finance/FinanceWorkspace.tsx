import type { PlanResult } from '../../domain/planning';
import { EmptyState } from '../common/EmptyState';
import { ProvenanceBadge } from '../common/ProvenanceBadge';
import {
  VerificationGate,
  type VerificationStatus,
} from '../common/VerificationGate';
import {
  formatFinanceMetric,
  formatLedgerRows,
  type FormattedFinanceMetric,
} from './financePresentation';

interface FinanceWorkspaceProps {
  verificationStatus: VerificationStatus;
  activeJobId?: string | null;
  plan?: PlanResult | null;
}

function MetricMetadata({ lines }: { lines: string[] }) {
  if (lines.length === 0) return null;
  return (
    <div className="kpi-sub">
      {lines.map((line, idx) => (
        <div key={idx}>{line}</div>
      ))}
    </div>
  );
}

function LedgerCell({ metric }: { metric: FormattedFinanceMetric }) {
  return (
    <td>
      <div>
        <span>{metric.displayValue}</span>
        {metric.unit ? <span> {metric.unit}</span> : null}
      </div>
      <div style={{ marginTop: '4px' }}>
        <ProvenanceBadge kind={metric.badge.kind} label={metric.badge.label} />
      </div>
      <MetricMetadata lines={metric.metadataLines} />
    </td>
  );
}

export function FinanceWorkspace({
  verificationStatus,
  activeJobId,
  plan = null,
}: FinanceWorkspaceProps) {
  const totalCost = formatFinanceMetric(plan?.finance.totalCost);
  const projectedRevenue = formatFinanceMetric(plan?.finance.projectedRevenue);
  const netViability = formatFinanceMetric(plan?.finance.netViability);
  const ledgerRows = formatLedgerRows(plan?.finance.ledger);

  const hasPlan = Boolean(plan);

  return (
    <>
      <div className="workspace-header">
        <div>
          <span className="workspace-kicker">04 / FINANCIAL FEASIBILITY</span>
          <h1>Cost, Revenue &amp; Viability</h1>
          <p className="workspace-subtitle">
            Period-by-period cash flow, rehabilitation cost breakdown, and
            project funding viability.
          </p>
        </div>
        <div className="workspace-header-meta">
          {hasPlan ? (
            <span className="kpi-sub">Plan {plan?.planId}</span>
          ) : null}
          <ProvenanceBadge
            kind="unavailable"
            label={
              hasPlan
                ? 'Overall provenance unavailable'
                : 'Financial data unavailable'
            }
          />
        </div>
      </div>

      <section className="panel" aria-label="Plan verification status">
        <VerificationGate
          status={verificationStatus}
          title={activeJobId ? `Job ${activeJobId}` : 'No verified plan loaded'}
          message={
            verificationStatus === 'unavailable'
              ? 'Financial ledger, cost breakdown, and viability metrics remain unavailable until canonical PlanResult and VerificationReport contracts are published and verified.'
              : undefined
          }
        />
      </section>

      <section className="kpi-grid" aria-label="Financial summary">
        <div className="kpi-card">
          <div className="kpi-head">
            <span className="kpi-label">Total Project Cost</span>
            <ProvenanceBadge
              kind={totalCost.badge.kind}
              label={totalCost.badge.label}
            />
          </div>
          <div className="kpi-value">
            {totalCost.displayValue}
            {totalCost.unit ? ` ${totalCost.unit}` : ''}
          </div>
          {totalCost.metadataLines.length > 0 ? (
            <MetricMetadata lines={totalCost.metadataLines} />
          ) : (
            <div className="kpi-sub">
              {totalCost.isUnavailable ? 'Awaiting verified cost model' : 'No additional metadata'}
            </div>
          )}
        </div>

        <div className="kpi-card">
          <div className="kpi-head">
            <span className="kpi-label">Projected Revenue</span>
            <ProvenanceBadge
              kind={projectedRevenue.badge.kind}
              label={projectedRevenue.badge.label}
            />
          </div>
          <div className="kpi-value">
            {projectedRevenue.displayValue}
            {projectedRevenue.unit ? ` ${projectedRevenue.unit}` : ''}
          </div>
          {projectedRevenue.metadataLines.length > 0 ? (
            <MetricMetadata lines={projectedRevenue.metadataLines} />
          ) : (
            <div className="kpi-sub">
              {projectedRevenue.isUnavailable
                ? 'Awaiting verified revenue model'
                : 'No additional metadata'}
            </div>
          )}
        </div>

        <div className="kpi-card">
          <div className="kpi-head">
            <span className="kpi-label">Net Viability / Gap</span>
            <ProvenanceBadge
              kind={netViability.badge.kind}
              label={netViability.badge.label}
            />
          </div>
          <div className="kpi-value">
            {netViability.displayValue}
            {netViability.unit ? ` ${netViability.unit}` : ''}
          </div>
          {netViability.metadataLines.length > 0 ? (
            <MetricMetadata lines={netViability.metadataLines} />
          ) : (
            <div className="kpi-sub">
              {netViability.isUnavailable
                ? 'Awaiting verified cash-flow ledger'
                : 'No additional metadata'}
            </div>
          )}
        </div>
      </section>

      <section className="panel" aria-label="Period cash-flow ledger">
        <div className="panel-head">
          <h2>Period Cash-Flow Ledger</h2>
          {ledgerRows.length > 0 ? (
            <span className="kpi-sub">
              {ledgerRows.length} period{ledgerRows.length === 1 ? '' : 's'}
            </span>
          ) : (
            <ProvenanceBadge kind="unavailable" />
          )}
        </div>
        {ledgerRows.length > 0 ? (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th scope="col" style={{ textAlign: 'left', padding: '8px' }}>
                    Period
                  </th>
                  <th scope="col" style={{ textAlign: 'left', padding: '8px' }}>
                    Inflow
                  </th>
                  <th scope="col" style={{ textAlign: 'left', padding: '8px' }}>
                    Outflow
                  </th>
                  <th scope="col" style={{ textAlign: 'left', padding: '8px' }}>
                    Net Balance
                  </th>
                </tr>
              </thead>
              <tbody>
                {ledgerRows.map((row, idx) => (
                  <tr key={`${row.periodLabel}-${idx}`}>
                    <th scope="row" style={{ textAlign: 'left', padding: '8px' }}>
                      {row.periodLabel}
                    </th>
                    <LedgerCell metric={row.inflow} />
                    <LedgerCell metric={row.outflow} />
                    <LedgerCell metric={row.netBalance} />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            title="Period cash-flow ledger unavailable"
            description="Period-by-period inflows, outflows, and cumulative balance will activate once canonical PlanResult and VerificationReport schemas are published and verified."
            badge={<ProvenanceBadge kind="unavailable" />}
          />
        )}
      </section>

      <div className="overview-grid">
        <section className="panel" aria-label="Cost breakdown">
          <div className="panel-head">
            <h2>Cost Breakdown</h2>
            <ProvenanceBadge kind="unavailable" />
          </div>
          <EmptyState
            title="Cost breakdown unavailable"
            description="Construction, transit, and rehabilitation cost line items require a verified financial model."
            badge={<ProvenanceBadge kind="unavailable" />}
          />
        </section>

        <section className="panel" aria-label="Revenue and funding sources">
          <div className="panel-head">
            <h2>Revenue &amp; Funding Sources</h2>
            <ProvenanceBadge kind="unavailable" />
          </div>
          <EmptyState
            title="Revenue and funding unavailable"
            description="Saleable component revenues and public/private funding tranches will appear once verified plan outputs are available."
            badge={<ProvenanceBadge kind="unavailable" />}
          />
        </section>
      </div>
    </>
  );
}
