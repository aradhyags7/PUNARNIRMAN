import type { PlanResult } from '../../domain/planning';
import { EmptyState } from '../common/EmptyState';
import { ProvenanceBadge } from '../common/ProvenanceBadge';
import {
  VerificationGate,
  type VerificationStatus,
} from '../common/VerificationGate';
import {
  formatSocialMetric,
  type FormattedSocialMetric,
} from './socialPresentation';

interface SocialWorkspaceProps {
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

function SocialKpiCard({
  label,
  fallbackSub,
  metric,
}: {
  label: string;
  fallbackSub: string;
  metric: FormattedSocialMetric;
}) {
  return (
    <div className="kpi-card">
      <div className="kpi-head">
        <span className="kpi-label">{label}</span>
        <ProvenanceBadge kind={metric.badge.kind} label={metric.badge.label} />
      </div>
      <div className="kpi-value">
        {metric.displayValue}
        {metric.unit ? ` ${metric.unit}` : ''}
      </div>
      {metric.metadataLines.length > 0 ? (
        <MetricMetadata lines={metric.metadataLines} />
      ) : (
        <div className="kpi-sub">
          {metric.isUnavailable ? fallbackSub : 'No additional metadata'}
        </div>
      )}
    </div>
  );
}

export function SocialWorkspace({
  verificationStatus,
  activeJobId,
  plan = null,
}: SocialWorkspaceProps) {
  const rehabilitationCoverage = formatSocialMetric(
    plan?.social.rehabilitationCoverage
  );
  const livelihoodUnits = formatSocialMetric(plan?.social.livelihoodUnits);
  const accessibleUnits = formatSocialMetric(plan?.social.accessibleUnits);
  const waterDemand = formatSocialMetric(plan?.infrastructure.waterDemand);
  const sanitationCapacity = formatSocialMetric(
    plan?.infrastructure.sanitationCapacity
  );
  const openSpaceRatio = formatSocialMetric(
    plan?.infrastructure.openSpaceRatio
  );

  const hasPlan = Boolean(plan);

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
          {hasPlan ? (
            <span className="kpi-sub">Plan {plan?.planId}</span>
          ) : null}
          <ProvenanceBadge
            kind="unavailable"
            label={
              hasPlan
                ? 'Overall provenance unavailable'
                : 'Social data unavailable'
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
              ? 'Summary metrics render from a validated PlanResult when supplied; detailed household relocation, livelihood allocation, and infrastructure breakdowns remain unavailable until canonical backend contracts are published and verified.'
              : undefined
          }
        />
      </section>

      <section className="kpi-grid" aria-label="Social impact summary">
        <SocialKpiCard
          label="Rehabilitation Coverage"
          fallbackSub="Awaiting verified household records"
          metric={rehabilitationCoverage}
        />
        <SocialKpiCard
          label="Livelihood Units"
          fallbackSub="Awaiting verified unit allocation"
          metric={livelihoodUnits}
        />
        <SocialKpiCard
          label="Accessible Units"
          fallbackSub="Awaiting verified unit allocation"
          metric={accessibleUnits}
        />
      </section>

      <section className="kpi-grid" aria-label="Infrastructure summary">
        <SocialKpiCard
          label="Water Demand"
          fallbackSub="Awaiting verified utility demand"
          metric={waterDemand}
        />
        <SocialKpiCard
          label="Sanitation Capacity"
          fallbackSub="Awaiting verified utility capacity"
          metric={sanitationCapacity}
        />
        <SocialKpiCard
          label="Open Space Ratio"
          fallbackSub="Awaiting verified open-space metric"
          metric={openSpaceRatio}
        />
      </section>

      <section className="panel" aria-label="Household relocation and coverage">
        <div className="panel-head">
          <h2>Household Relocation &amp; Coverage</h2>
          <ProvenanceBadge kind="unavailable" />
        </div>
        <EmptyState
          title="Detailed household relocation breakdown unavailable"
          description="Household-level relocation and transit-coverage breakdowns are not yet supported in PlanResult and remain unavailable."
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
            title="Detailed livelihood allocation breakdown unavailable"
            description="Block-level commercial, micro-enterprise, and accessible unit breakdowns are not yet supported in PlanResult."
            badge={<ProvenanceBadge kind="unavailable" />}
          />
        </section>

        <section className="panel" aria-label="Civic and utility infrastructure">
          <div className="panel-head">
            <h2>Civic &amp; Utility Infrastructure</h2>
            <ProvenanceBadge kind="unavailable" />
          </div>
          <EmptyState
            title="Detailed infrastructure breakdown unavailable"
            description="Per-block water, sanitation, open-space, and social amenity capacity breakdowns are not yet supported in PlanResult."
            badge={<ProvenanceBadge kind="unavailable" />}
          />
        </section>
      </div>
    </>
  );
}
