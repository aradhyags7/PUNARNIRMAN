import type { PlanResult } from '../../domain/planning';
import { EmptyState } from '../common/EmptyState';
import { ProvenanceBadge } from '../common/ProvenanceBadge';
import {
  VerificationGate,
  type VerificationStatus,
} from '../common/VerificationGate';
import {
  formatPhasingPeriods,
  formatPhasingSummary,
  formatPhasingTransitions,
  type FormattedPhasingMetric,
} from './phasingPresentation';

interface PhasingWorkspaceProps {
  verificationStatus: VerificationStatus;
  activeJobId?: string | null;
  plan?: PlanResult | null;
}

function renderKpiCard(
  label: string,
  metric: FormattedPhasingMetric,
  unavailableSub: string
) {
  return (
    <div className="kpi-card">
      <div className="kpi-head">
        <span className="kpi-label">{label}</span>
        <ProvenanceBadge kind={metric.badge.kind} label={metric.badge.label} />
      </div>
      <div className="kpi-value">
        <span>{metric.displayValue}</span>
        {metric.unit ? <span> {metric.unit}</span> : null}
      </div>
      <div className="kpi-sub">
        {metric.metadataLines.length > 0 ? (
          metric.metadataLines.map((line, idx) => <div key={idx}>{line}</div>)
        ) : (
          <span>{metric.isUnavailable ? unavailableSub : 'Supplied'}</span>
        )}
      </div>
    </div>
  );
}

export function PhasingWorkspace({
  verificationStatus,
  activeJobId,
  plan = null,
}: PhasingWorkspaceProps) {
  const hasPlan = Boolean(plan);
  const summary = formatPhasingSummary(plan);
  const periodRows = formatPhasingPeriods(plan);
  const transitionRows = formatPhasingTransitions(plan);

  return (
    <>
      <div className="workspace-header">
        <div>
          <span className="workspace-kicker">03 / REDEVELOPMENT PHASING</span>
          <h1>Phasing &amp; Schedule Timeline</h1>
          <p className="workspace-subtitle">
            Display supplied period-by-period block transitions, rehabilitation
            housing delivery, and construction crew allocation with per-metric
            provenance.
          </p>
        </div>
        <div className="workspace-header-meta">
          {hasPlan ? (
            <span className="kpi-sub">Plan {plan?.planId}</span>
          ) : null}
          <ProvenanceBadge
            kind="unavailable"
            label={
              hasPlan ? 'Overall provenance unavailable' : 'Plan data unavailable'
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
              ? 'Schedule, block transitions, and crew allocations reflect supplied plan data; backend verification remains unavailable.'
              : undefined
          }
        />
      </section>

      <section className="kpi-grid" aria-label="Phasing summary">
        {renderKpiCard(
          'Planning Horizon',
          summary.horizonPeriods,
          'Periods not yet available'
        )}
        {renderKpiCard(
          'Scheduled Blocks',
          summary.scheduledBlocks,
          'Awaiting block sequence'
        )}
        {renderKpiCard(
          'Housing Delivery',
          summary.totalHousingDelivered,
          'Awaiting unit delivery'
        )}
      </section>

      <section className="panel" aria-label="Period-based timeline">
        <div className="panel-head">
          <h2>Period-Based Timeline</h2>
          {periodRows.length > 0 ? (
            <span className="kpi-sub">
              {periodRows.length} period{periodRows.length === 1 ? '' : 's'}
            </span>
          ) : (
            <ProvenanceBadge kind="unavailable" />
          )}
        </div>
        {periodRows.length > 0 ? (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th scope="col" style={{ textAlign: 'left', padding: '8px' }}>
                    Period
                  </th>
                  <th scope="col" style={{ textAlign: 'left', padding: '8px' }}>
                    Transitions
                  </th>
                  <th scope="col" style={{ textAlign: 'left', padding: '8px' }}>
                    Housing Delivered
                  </th>
                  <th scope="col" style={{ textAlign: 'left', padding: '8px' }}>
                    Crew Allocated
                  </th>
                </tr>
              </thead>
              <tbody>
                {periodRows.map((row) => (
                  <tr key={row.period}>
                    <th scope="row" style={{ textAlign: 'left', padding: '8px' }}>
                      {row.label ? `${row.period} (${row.label})` : row.period}
                    </th>
                    <td style={{ padding: '8px' }}>{row.transitionCount}</td>
                    <td style={{ padding: '8px' }}>
                      <div>
                        <span>{row.housingDelivered.displayValue}</span>
                        {row.housingDelivered.unit ? (
                          <span> {row.housingDelivered.unit}</span>
                        ) : null}{' '}
                        <ProvenanceBadge
                          kind={row.housingDelivered.badge.kind}
                          label={row.housingDelivered.badge.label}
                        />
                      </div>
                      {row.housingDelivered.metadataLines.length > 0 ? (
                        <div className="kpi-sub">
                          {row.housingDelivered.metadataLines.map((line, idx) => (
                            <div key={idx}>{line}</div>
                          ))}
                        </div>
                      ) : null}
                    </td>
                    <td style={{ padding: '8px' }}>
                      <div>
                        <span>{row.crewAllocated.displayValue}</span>
                        {row.crewAllocated.unit ? (
                          <span> {row.crewAllocated.unit}</span>
                        ) : null}{' '}
                        <ProvenanceBadge
                          kind={row.crewAllocated.badge.kind}
                          label={row.crewAllocated.badge.label}
                        />
                      </div>
                      {row.crewAllocated.metadataLines.length > 0 ? (
                        <div className="kpi-sub">
                          {row.crewAllocated.metadataLines.map((line, idx) => (
                            <div key={idx}>{line}</div>
                          ))}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            title="Period timeline unavailable"
            description="No period-by-period schedule data is currently loaded."
            badge={<ProvenanceBadge kind="unavailable" />}
          />
        )}
      </section>

      <section className="panel" aria-label="Block transition schedule">
        <div className="panel-head">
          <h2>Block Transitions</h2>
          {transitionRows.length > 0 ? (
            <span className="kpi-sub">
              {transitionRows.length} transition
              {transitionRows.length === 1 ? '' : 's'}
            </span>
          ) : (
            <ProvenanceBadge kind="unavailable" />
          )}
        </div>
        {transitionRows.length > 0 ? (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th scope="col" style={{ textAlign: 'left', padding: '8px' }}>
                    Period
                  </th>
                  <th scope="col" style={{ textAlign: 'left', padding: '8px' }}>
                    Block ID
                  </th>
                  <th scope="col" style={{ textAlign: 'left', padding: '8px' }}>
                    From State
                  </th>
                  <th scope="col" style={{ textAlign: 'left', padding: '8px' }}>
                    To State
                  </th>
                </tr>
              </thead>
              <tbody>
                {transitionRows.map((row, idx) => (
                  <tr key={`${row.period}-${row.blockId}-${idx}`}>
                    <th scope="row" style={{ textAlign: 'left', padding: '8px' }}>
                      {row.label ? `${row.period} (${row.label})` : row.period}
                    </th>
                    <td style={{ padding: '8px' }}>{row.blockId}</td>
                    <td style={{ padding: '8px' }}>{row.fromState}</td>
                    <td style={{ padding: '8px' }}>{row.toState}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            title="Block transition sequence unavailable"
            description="No block-level staging, demolition, or handover transitions are currently loaded."
            badge={<ProvenanceBadge kind="unavailable" />}
          />
        )}
      </section>

      <div className="overview-grid">
        <section className="panel" aria-label="Rehabilitation housing delivery">
          <div className="panel-head">
            <h2>Rehabilitation Housing</h2>
            <ProvenanceBadge kind="unavailable" />
          </div>
          <EmptyState
            title="Housing delivery schedule unavailable"
            description="Cumulative vs. target rehabilitation housing curves are not supported by the current schedule contract."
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
            description="Detailed crew capacity and block-assignment breakdowns are not supported by the current schedule contract."
            badge={<ProvenanceBadge kind="unavailable" />}
          />
        </section>
      </div>
    </>
  );
}
