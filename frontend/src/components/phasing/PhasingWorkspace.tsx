import { EmptyState } from '../common/EmptyState';
import { ProvenanceBadge } from '../common/ProvenanceBadge';
import {
  VerificationGate,
  type VerificationStatus,
} from '../common/VerificationGate';

interface PhasingWorkspaceProps {
  verificationStatus: VerificationStatus;
  activeJobId?: string | null;
}

export function PhasingWorkspace({
  verificationStatus,
  activeJobId,
}: PhasingWorkspaceProps) {
  return (
    <>
      <div className="workspace-header">
        <div>
          <span className="workspace-kicker">03 / REDEVELOPMENT PHASING</span>
          <h1>Phasing &amp; Schedule Timeline</h1>
          <p className="workspace-subtitle">
            Period-by-period block transitions, rehabilitation housing delivery,
            and construction crew allocation.
          </p>
        </div>
        <div className="workspace-header-meta">
          <ProvenanceBadge kind="unavailable" label="Plan data unavailable" />
        </div>
      </div>

      <section className="panel" aria-label="Plan verification status">
        <VerificationGate
          status={verificationStatus}
          title={activeJobId ? `Job ${activeJobId}` : 'No verified plan loaded'}
          message={
            verificationStatus === 'unavailable'
              ? 'Schedule, block transitions, and crew allocations remain unavailable until canonical PlanResult and VerificationReport contracts are published and verified.'
              : undefined
          }
        />
      </section>

      <section className="kpi-grid" aria-label="Phasing summary">
        <div className="kpi-card">
          <div className="kpi-head">
            <span className="kpi-label">Planning Horizon</span>
            <ProvenanceBadge kind="unavailable" />
          </div>
          <div className="kpi-value">—</div>
          <div className="kpi-sub">Periods not yet available</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-head">
            <span className="kpi-label">Scheduled Blocks</span>
            <ProvenanceBadge kind="unavailable" />
          </div>
          <div className="kpi-value">—</div>
          <div className="kpi-sub">Awaiting verified block sequence</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-head">
            <span className="kpi-label">Housing Delivery</span>
            <ProvenanceBadge kind="unavailable" />
          </div>
          <div className="kpi-value">—</div>
          <div className="kpi-sub">Awaiting verified unit delivery</div>
        </div>
      </section>

      <section className="panel" aria-label="Period-based timeline">
        <div className="panel-head">
          <h2>Period-Based Timeline</h2>
          <ProvenanceBadge kind="unavailable" />
        </div>
        <EmptyState
          title="Period timeline unavailable"
          description="Period-by-period schedule rendering will activate once canonical PlanResult and VerificationReport schemas are published and verified."
          badge={<ProvenanceBadge kind="unavailable" />}
        />
      </section>

      <section className="panel" aria-label="Block transition schedule">
        <div className="panel-head">
          <h2>Block Transitions</h2>
          <ProvenanceBadge kind="unavailable" />
        </div>
        <EmptyState
          title="Block transition sequence unavailable"
          description="Block-level staging, demolition, and handover transitions require a verified optimization plan."
          badge={<ProvenanceBadge kind="unavailable" />}
        />
      </section>

      <div className="overview-grid">
        <section className="panel" aria-label="Rehabilitation housing delivery">
          <div className="panel-head">
            <h2>Rehabilitation Housing</h2>
            <ProvenanceBadge kind="unavailable" />
          </div>
          <EmptyState
            title="Housing delivery schedule unavailable"
            description="Cumulative and per-period rehabilitation housing units will appear once verified plan outputs are available."
            badge={<ProvenanceBadge kind="unavailable" />}
          />
        </section>

        <section className="panel" aria-label="Construction crew allocation">
          <div className="panel-head">
            <h2>Construction Crew Allocation</h2>
            <ProvenanceBadge kind="unavailable" />
          </div>
          <EmptyState
            title="Crew allocation unavailable"
            description="Per-period crew capacity and block assignments require a verified schedule."
            badge={<ProvenanceBadge kind="unavailable" />}
          />
        </section>
      </div>
    </>
  );
}
