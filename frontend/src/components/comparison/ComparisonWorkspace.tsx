import { EmptyState } from '../common/EmptyState';
import { ProvenanceBadge } from '../common/ProvenanceBadge';
import {
  VerificationGate,
  type VerificationStatus,
} from '../common/VerificationGate';

interface ComparisonWorkspaceProps {
  verificationStatus: VerificationStatus;
  activeJobId?: string | null;
}

export function ComparisonWorkspace({
  verificationStatus,
  activeJobId,
}: ComparisonWorkspaceProps) {
  return (
    <>
      <div className="workspace-header">
        <div>
          <span className="workspace-kicker">06 / SCENARIO COMPARISON</span>
          <h1>Side-by-Side Plan Comparison</h1>
          <p className="workspace-subtitle">
            Compare immutable original and cost-shock replanning outcomes across
            verified runs.
          </p>
        </div>
        <div className="workspace-header-meta">
          <ProvenanceBadge kind="unavailable" label="Comparison data unavailable" />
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
            <ProvenanceBadge kind="unavailable" />
          </div>
          <div className="kpi-value">—</div>
          <div className="kpi-sub">Awaiting verified baseline plan</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-head">
            <span className="kpi-label">Alternative / Shock Run</span>
            <ProvenanceBadge kind="unavailable" />
          </div>
          <div className="kpi-value">—</div>
          <div className="kpi-sub">Awaiting verified comparison plan</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-head">
            <span className="kpi-label">Verified Delta</span>
            <ProvenanceBadge kind="unavailable" />
          </div>
          <div className="kpi-value">—</div>
          <div className="kpi-sub">Requires two verified runs</div>
        </div>
      </section>

      <section className="panel" aria-label="Scenario comparison matrix">
        <div className="panel-head">
          <h2>Side-by-Side Comparison Matrix</h2>
          <ProvenanceBadge kind="unavailable" />
        </div>
        <EmptyState
          title="No verified plans to compare"
          description="Select or generate two verified plans to inspect immutable plan IDs, solver statuses, and verified deltas."
          badge={<ProvenanceBadge kind="unavailable" />}
        />
      </section>
    </>
  );
}
