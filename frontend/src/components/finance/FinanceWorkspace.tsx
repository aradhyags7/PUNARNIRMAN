import { EmptyState } from '../common/EmptyState';
import { ProvenanceBadge } from '../common/ProvenanceBadge';
import {
  VerificationGate,
  type VerificationStatus,
} from '../common/VerificationGate';

interface FinanceWorkspaceProps {
  verificationStatus: VerificationStatus;
  activeJobId?: string | null;
}

export function FinanceWorkspace({
  verificationStatus,
  activeJobId,
}: FinanceWorkspaceProps) {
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
          <ProvenanceBadge kind="unavailable" label="Financial data unavailable" />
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
            <ProvenanceBadge kind="unavailable" />
          </div>
          <div className="kpi-value">—</div>
          <div className="kpi-sub">Awaiting verified cost model</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-head">
            <span className="kpi-label">Projected Revenue</span>
            <ProvenanceBadge kind="unavailable" />
          </div>
          <div className="kpi-value">—</div>
          <div className="kpi-sub">Awaiting verified revenue model</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-head">
            <span className="kpi-label">Net Viability / Gap</span>
            <ProvenanceBadge kind="unavailable" />
          </div>
          <div className="kpi-value">—</div>
          <div className="kpi-sub">Awaiting verified cash-flow ledger</div>
        </div>
      </section>

      <section className="panel" aria-label="Period cash-flow ledger">
        <div className="panel-head">
          <h2>Period Cash-Flow Ledger</h2>
          <ProvenanceBadge kind="unavailable" />
        </div>
        <EmptyState
          title="Period cash-flow ledger unavailable"
          description="Period-by-period inflows, outflows, and cumulative balance will activate once canonical PlanResult and VerificationReport schemas are published and verified."
          badge={<ProvenanceBadge kind="unavailable" />}
        />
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
