import { EmptyState } from '../common/EmptyState';
import { ProvenanceBadge } from '../common/ProvenanceBadge';
import {
  VerificationGate,
  type VerificationStatus,
} from '../common/VerificationGate';

interface SocialWorkspaceProps {
  verificationStatus: VerificationStatus;
  activeJobId?: string | null;
}

export function SocialWorkspace({
  verificationStatus,
  activeJobId,
}: SocialWorkspaceProps) {
  return (
    <>
      <div className="workspace-header">
        <div>
          <span className="workspace-kicker">
            05 / SOCIAL &amp; INFRASTRUCTURE IMPACT
          </span>
          <h1>Community &amp; Livelihood Impact</h1>
          <p className="workspace-subtitle">
            Rehabilitation coverage, accessible/livelihood unit allocation, and
            civic infrastructure capacity.
          </p>
        </div>
        <div className="workspace-header-meta">
          <ProvenanceBadge kind="unavailable" label="Social data unavailable" />
        </div>
      </div>

      <section className="panel" aria-label="Plan verification status">
        <VerificationGate
          status={verificationStatus}
          title={activeJobId ? `Job ${activeJobId}` : 'No verified plan loaded'}
          message={
            verificationStatus === 'unavailable'
              ? 'Household relocation, livelihood allocation, and infrastructure capacity metrics remain unavailable until canonical PlanResult and VerificationReport contracts are published and verified.'
              : undefined
          }
        />
      </section>

      <section className="kpi-grid" aria-label="Social and infrastructure summary">
        <div className="kpi-card">
          <div className="kpi-head">
            <span className="kpi-label">Rehabilitation Coverage</span>
            <ProvenanceBadge kind="unavailable" />
          </div>
          <div className="kpi-value">—</div>
          <div className="kpi-sub">Awaiting verified household records</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-head">
            <span className="kpi-label">Livelihood / Accessible Units</span>
            <ProvenanceBadge kind="unavailable" />
          </div>
          <div className="kpi-value">—</div>
          <div className="kpi-sub">Awaiting verified unit allocation</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-head">
            <span className="kpi-label">Infrastructure Capacity</span>
            <ProvenanceBadge kind="unavailable" />
          </div>
          <div className="kpi-value">—</div>
          <div className="kpi-sub">Awaiting verified utility demand</div>
        </div>
      </section>

      <section className="panel" aria-label="Household relocation and coverage">
        <div className="panel-head">
          <h2>Household Relocation &amp; Coverage</h2>
          <ProvenanceBadge kind="unavailable" />
        </div>
        <EmptyState
          title="Household relocation metrics unavailable"
          description="Household relocation and transit-coverage metrics will render only from verified backend responses with explicit assumption provenance."
          badge={<ProvenanceBadge kind="unavailable" />}
        />
      </section>

      <div className="overview-grid">
        <section className="panel" aria-label="Livelihood and accessible units">
          <div className="panel-head">
            <h2>Livelihood &amp; Accessible Units</h2>
            <ProvenanceBadge kind="unavailable" />
          </div>
          <EmptyState
            title="Livelihood unit allocation unavailable"
            description="Ground-floor commercial, micro-enterprise, and accessible unit allocations require a verified optimization plan."
            badge={<ProvenanceBadge kind="unavailable" />}
          />
        </section>

        <section className="panel" aria-label="Civic and utility infrastructure">
          <div className="panel-head">
            <h2>Civic &amp; Utility Infrastructure</h2>
            <ProvenanceBadge kind="unavailable" />
          </div>
          <EmptyState
            title="Infrastructure capacity unavailable"
            description="Water, sanitation, open-space, and social amenity capacity checks will appear once verified plan outputs are available."
            badge={<ProvenanceBadge kind="unavailable" />}
          />
        </section>
      </div>
    </>
  );
}
