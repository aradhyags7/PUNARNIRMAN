import { useCallback, useEffect, useRef, useState } from 'react';
import MapWorkspace from './components/MapWorkspace';
import { EmptyState } from './components/common/EmptyState';
import { ErrorBanner } from './components/common/ErrorBanner';
import { LoadingState } from './components/common/LoadingState';
import { ProvenanceBadge } from './components/common/ProvenanceBadge';
import {
  VerificationGate,
  type VerificationStatus,
} from './components/common/VerificationGate';
import { AppShell } from './components/layout/AppShell';
import type { WorkspaceId } from './components/layout/WorkspaceNav';
import { useTheme } from './hooks/useTheme';
import { api, type Job, type Preset, type ScenarioSummary } from './services/api';

export default function App() {
  const { theme, toggleTheme } = useTheme();
  const [workspace, setWorkspace] = useState<WorkspaceId>('overview');

  const [health, setHealth] = useState<{ schema_version?: string } | null>(null);
  const [scenarios, setScenarios] = useState<ScenarioSummary[]>([]);
  const [scenario, setScenario] = useState('');
  const [preset, setPreset] = useState<Preset>('balanced');
  const [capital, setCapital] = useState(100000000);
  const [crews, setCrews] = useState(2);
  const [standard, setStandard] = useState(100);
  const [accessible, setAccessible] = useState(10);
  const [livelihood, setLivelihood] = useState(20);
  const [horizon, setHorizon] = useState(8);
  const [job, setJob] = useState<Job | null>(null);
  const [state, setState] = useState('READY');
  const [error, setError] = useState('');
  const [apiUp, setApiUp] = useState(false);
  const [loading, setLoading] = useState(true);
  const [plan, setPlan] = useState<unknown>(null);
  const [verification, setVerification] = useState<unknown>(null);
  const [shockPeriod, setShockPeriod] = useState(2);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    let live = true;
    Promise.allSettled([api.health(), api.scenarios()]).then(([h, s]) => {
      if (!live) return;
      if (h.status === 'fulfilled') {
        setHealth(h.value);
        setApiUp(true);
      }
      if (s.status === 'fulfilled') {
        setScenarios(s.value);
        if (s.value.length) setScenario(s.value[0].scenario_id);
      }
      setLoading(false);
    });
    return () => {
      live = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const poll = useCallback(async (id: string) => {
    try {
      const next = await api.job(id);
      setJob(next);
      if (next.status === 'QUEUED' || next.status === 'RUNNING') {
        setState(next.status);
        timer.current = window.setTimeout(() => void poll(id), 2500);
        return;
      }
      if (next.status === 'FAILED') {
        setState('FAILED');
        setError(next.error || 'The job failed. No plan was produced.');
        return;
      }
      if (next.status === 'SUCCEEDED') {
        if (next.solver_status === 'INFEASIBLE') {
          setState('INFEASIBLE');
          setError('The solver proved the configured scenario infeasible.');
          return;
        }
        if (
          next.solver_status === 'UNKNOWN' ||
          next.solver_status === 'MODEL_INVALID'
        ) {
          setState(next.solver_status);
          setError(
            `Solver status is ${next.solver_status}. This is not an infeasibility verdict.`
          );
          return;
        }
        if (!next.plan_id) {
          setState('FAILED');
          setError('The completed job did not return a plan identifier.');
          return;
        }
        const values = await Promise.all([
          api.plan(next.plan_id),
          api.verification(next.plan_id),
        ]);
        setPlan(values[0]);
        setVerification(values[1]);
        setState('RESULT RECEIVED');
      }
    } catch (e) {
      setState('FAILED');
      setError(
        e instanceof Error ? e.message : 'Unable to retrieve job status.'
      );
    }
  }, []);

  async function run() {
    setError('');
    setPlan(null);
    setVerification(null);
    setState('SUBMITTING');
    try {
      const created = await api.optimize({
        scenario_id: scenario,
        preset,
        overrides: {
          initial_capital_inr: capital,
          max_parallel_crews: crews,
          starter_housing: { standard, accessible, livelihood },
          horizon_periods: horizon,
        },
      });
      setJob({ job_id: created.job_id, status: created.status });
      void poll(created.job_id);
    } catch (e) {
      setState('FAILED');
      setError(
        e instanceof Error ? e.message : 'Optimization request failed.'
      );
    }
  }

  async function stress() {
    if (!job?.plan_id) return;
    setError('');
    setState('SUBMITTING');
    try {
      const created = await api.replan(job.plan_id, {
        schema_version: '1.0',
        plan_id: job.plan_id,
        disruption: {
          type: 'construction_cost_increase',
          effective_period: shockPeriod,
          increase_basis_points: 2500,
        },
        preset,
      });
      setPlan(null);
      setVerification(null);
      setJob({ job_id: created.job_id, status: created.status });
      void poll(created.job_id);
    } catch (e) {
      setState('FAILED');
      setError(
        e instanceof Error ? e.message : 'Replanning request failed.'
      );
    }
  }

  const busy =
    state === 'SUBMITTING' || state === 'QUEUED' || state === 'RUNNING';

  // Verification remains unavailable until canonical VerificationReport parsing is added in Milestone 2.
  const verificationStatus: VerificationStatus = 'unavailable';

  return (
    <AppShell
      activeWorkspace={workspace}
      onSelectWorkspace={setWorkspace}
      apiUp={apiUp}
      schemaVersion={health?.schema_version}
      theme={theme}
      onToggleTheme={toggleTheme}
    >
      {workspace === 'overview' && (
        <>
          <div className="workspace-header">
            <div>
              <span className="workspace-kicker">
                URBAN SYSTEMS / PLANNING WORKSPACE
              </span>
              <h1>Rebuild cities. Preserve communities.</h1>
              <p className="workspace-subtitle">
                Model the sequence, resources, and financial constraints behind
                occupied-neighbourhood redevelopment.
              </p>
            </div>
          </div>

          <div className="overview-grid">
            <aside className="stack">
              <section className="panel">
                <div className="section-title">
                  <span className="section-index">01</span>
                  <div>
                    <h2>Scenario setup</h2>
                    <p>Configure planning assumptions</p>
                  </div>
                </div>

                {loading ? (
                  <LoadingState message="Loading available scenarios…" />
                ) : scenarios.length ? (
                  <>
                    <label className="field-label">
                      Study scenario
                      <select
                        value={scenario}
                        onChange={(e) => setScenario(e.target.value)}
                      >
                        {scenarios.map((s) => (
                          <option key={s.scenario_id} value={s.scenario_id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="field-label">
                      Optimization objective
                      <select
                        value={preset}
                        onChange={(e) => setPreset(e.target.value as Preset)}
                      >
                        <option value="balanced">Balanced redevelopment</option>
                        <option value="cost">Cost-conscious</option>
                        <option value="time">Time-conscious</option>
                      </select>
                    </label>

                    <label className="field-label">
                      Initial capital{' '}
                      <strong>{(capital / 10000000).toFixed(1)} Cr</strong>
                      <input
                        type="range"
                        min="10000000"
                        max="1000000000"
                        step="10000000"
                        value={capital}
                        onChange={(e) => setCapital(Number(e.target.value))}
                      />
                    </label>

                    <label className="field-label">
                      Parallel construction crews <strong>{crews}</strong>
                      <input
                        type="range"
                        min="1"
                        max="8"
                        value={crews}
                        onChange={(e) => setCrews(Number(e.target.value))}
                      />
                    </label>

                    <div className="subhead">
                      STARTER REHABILITATION HOUSING
                    </div>
                    <div className="numbers-grid">
                      <label className="field-label">
                        Standard
                        <input
                          type="number"
                          min="0"
                          step="1"
                          value={standard}
                          onChange={(e) =>
                            setStandard(
                              Math.max(0, Math.floor(Number(e.target.value) || 0))
                            )
                          }
                        />
                      </label>
                      <label className="field-label">
                        Accessible
                        <input
                          type="number"
                          min="0"
                          step="1"
                          value={accessible}
                          onChange={(e) =>
                            setAccessible(
                              Math.max(0, Math.floor(Number(e.target.value) || 0))
                            )
                          }
                        />
                      </label>
                      <label className="field-label">
                        Livelihood
                        <input
                          type="number"
                          min="0"
                          step="1"
                          value={livelihood}
                          onChange={(e) =>
                            setLivelihood(
                              Math.max(0, Math.floor(Number(e.target.value) || 0))
                            )
                          }
                        />
                      </label>
                    </div>

                    <label className="field-label">
                      Planning horizon{' '}
                      <strong>
                        {horizon} periods / {horizon * 6} months
                      </strong>
                      <input
                        type="range"
                        min="2"
                        max="24"
                        value={horizon}
                        onChange={(e) => setHorizon(Number(e.target.value))}
                      />
                    </label>

                    <button
                      type="button"
                      className="btn-primary"
                      disabled={!apiUp || busy || !scenario}
                      onClick={() => void run()}
                    >
                      {busy
                        ? 'Processing job…'
                        : 'Generate redevelopment plan'}
                    </button>
                    <small className="hint">
                      Every run submits a validated scenario to the backend. No
                      browser-generated schedule is used.
                    </small>
                  </>
                ) : (
                  <EmptyState
                    title="No scenarios published"
                    description="The backend scenario API and geospatial dataset are not available yet. This workspace will populate when those workstreams publish their outputs."
                    badge={<ProvenanceBadge kind="unavailable" />}
                  />
                )}
              </section>

              <section className="panel">
                <div className="section-title">
                  <span className="section-index">02</span>
                  <div>
                    <h2>Data integrity</h2>
                    <p>Evidence and assumptions</p>
                  </div>
                </div>
                <div className="provenance-row">
                  <span>Geospatial layers</span>
                  <ProvenanceBadge kind="unavailable" label="Awaiting data" />
                </div>
                <div className="provenance-row">
                  <span>Household assumptions</span>
                  <ProvenanceBadge kind="estimated" label="Scenario-configured" />
                </div>
                <div className="provenance-row">
                  <span>Financial inputs</span>
                  <ProvenanceBadge kind="user-provided" label="User-configured" />
                </div>
              </section>
            </aside>

            <section className="stack">
              <MapWorkspace theme={theme} />

              <section className="panel">
                <div className="section-title">
                  <span className="section-index">03</span>
                  <div>
                    <h2>Optimization execution</h2>
                    <p>Asynchronous solver workflow</p>
                  </div>
                  <span className="status-pill">{state}</span>
                </div>

                {job ? (
                  <div className="job-grid">
                    <div>
                      <small>JOB IDENTIFIER</small>
                      <code>{job.job_id}</code>
                    </div>
                    <div>
                      <small>JOB STATE</small>
                      <strong>{job.status}</strong>
                    </div>
                    <div>
                      <small>SOLVER STATE</small>
                      <strong>{job.solver_status ?? 'PENDING'}</strong>
                    </div>
                  </div>
                ) : (
                  <EmptyState
                    title="No active optimization job"
                    description="Configure a scenario and run the optimizer to inspect a real job."
                  />
                )}

                {error && <ErrorBanner message={error} />}

                {plan ? (
                  <div className="state-box">
                    <strong>Plan and verification responses received</strong>
                    <p>
                      The immutable plan and independent verification response
                      have been fetched. Detailed rendering is gated until the
                      canonical PlanResult and VerificationReport schemas are
                      published by the backend owner.
                    </p>
                    <label className="field-label">
                      Effective period
                      <input
                        type="number"
                        min="0"
                        max="24"
                        value={shockPeriod}
                        onChange={(e) =>
                          setShockPeriod(
                            Math.max(0, Math.floor(Number(e.target.value) || 0))
                          )
                        }
                      />
                    </label>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => void stress()}
                    >
                      Replan with +25% construction cost
                    </button>
                  </div>
                ) : null}
              </section>
            </section>

            <aside className="stack">
              <section className="panel">
                <div className="section-title">
                  <span className="section-index">04</span>
                  <div>
                    <h2>Plan intelligence</h2>
                    <p>Verified outputs only</p>
                  </div>
                </div>
                <VerificationGate
                  status={verificationStatus}
                  title={
                    verification
                      ? 'Verification payload retrieved'
                      : 'Awaiting verified plan'
                  }
                  message="Timeline, solver diagnostics, and financial values will be rendered only from the backend canonical response and only after verification is accepted."
                />
              </section>

              <section className="panel">
                <div className="section-title">
                  <span className="section-index">05</span>
                  <div>
                    <h2>Map state legend</h2>
                    <p>Block status visual language</p>
                  </div>
                </div>
                {[
                  ['#89958c', 'Existing occupied block'],
                  ['#8eb2f4', 'Planned construction'],
                  ['#d9ad68', 'Active construction'],
                  ['#83b99b', 'Completed rehabilitation'],
                  ['#d98179', 'Restricted / unavailable'],
                ].map(([color, label]) => (
                  <div className="legend-row" key={label}>
                    <i style={{ background: color }} aria-hidden="true" />
                    <span>{label}</span>
                  </div>
                ))}
                <small className="hint">
                  The legend defines the visual language. No block receives a
                  construction state until verified schedule events are
                  available.
                </small>
              </section>

              <section className="panel caution-panel">
                <strong>Decision-support, not authorization</strong>
                <p>
                  Outputs depend on supplied data and assumptions. They are not
                  statutory approvals, structural certifications, or resident
                  consent.
                </p>
              </section>
            </aside>
          </div>
        </>
      )}

      {workspace === 'spatial' && (
        <>
          <div className="workspace-header">
            <div>
              <span className="workspace-kicker">02 / SPATIAL PLANNING</span>
              <h1>Dharavi Spatial Workspace</h1>
              <p className="workspace-subtitle">
                Source-derived geographic context, building footprints, and
                redevelopment block boundaries.
              </p>
            </div>
            <ProvenanceBadge kind="unavailable" label="GeoJSON awaiting publication" />
          </div>

          <div className="spatial-grid">
            <MapWorkspace theme={theme} />
            <aside className="stack">
              <section className="panel">
                <h2>3D &amp; Basemap Readiness</h2>
                <EmptyState
                  title="MapLibre 2.5D ready · 3D datasets unavailable"
                  description="No building height attributes, DEM terrain, or 3D Tiles are published in the repository yet. MapLibre GL JS is preserved; illustrative geometry is not presented as real Dharavi geometry."
                  badge={<ProvenanceBadge kind="unavailable" />}
                />
              </section>
            </aside>
          </div>
        </>
      )}

      {workspace === 'phasing' && (
        <>
          <div className="workspace-header">
            <div>
              <span className="workspace-kicker">03 / REDEVELOPMENT PHASING</span>
              <h1>Phasing &amp; Schedule Timeline</h1>
              <p className="workspace-subtitle">
                Period-by-period block transitions, crew allocation, and
                rehabilitation housing delivery.
              </p>
            </div>
          </div>
          <section className="panel">
            <VerificationGate status={verificationStatus} />
            <EmptyState
              title="Phasing timeline unavailable"
              description="Period-by-period schedule rendering will activate once canonical PlanResult and VerificationReport schemas are published and verified."
              badge={<ProvenanceBadge kind="unavailable" />}
            />
          </section>
        </>
      )}

      {workspace === 'finance' && (
        <>
          <div className="workspace-header">
            <div>
              <span className="workspace-kicker">04 / FINANCIAL FEASIBILITY</span>
              <h1>Cash Flow &amp; Cost-Shock Analysis</h1>
              <p className="workspace-subtitle">
                Backend-derived capital expenditure, sale revenue lag, and
                stress-test deltas.
              </p>
            </div>
          </div>
          <section className="panel">
            <VerificationGate status={verificationStatus} />
            <EmptyState
              title="Financial model outputs unavailable"
              description="Cash-flow curves and cost-shock deltas will render strictly from verified backend PlanResult responses."
              badge={<ProvenanceBadge kind="unavailable" />}
            />
          </section>
        </>
      )}

      {workspace === 'social' && (
        <>
          <div className="workspace-header">
            <div>
              <span className="workspace-kicker">
                05 / SOCIAL &amp; INFRASTRUCTURE IMPACT
              </span>
              <h1>Community &amp; Livelihood Impact</h1>
              <p className="workspace-subtitle">
                Rehabilitation coverage, accessible/livelihood unit allocation,
                and infrastructure capacity.
              </p>
            </div>
          </div>
          <section className="panel">
            <VerificationGate status={verificationStatus} />
            <EmptyState
              title="Social &amp; infrastructure metrics unavailable"
              description="Household relocation and livelihood metrics will render only from verified backend responses with explicit assumption provenance."
              badge={<ProvenanceBadge kind="unavailable" />}
            />
          </section>
        </>
      )}

      {workspace === 'compare' && (
        <>
          <div className="workspace-header">
            <div>
              <span className="workspace-kicker">06 / SCENARIO COMPARISON</span>
              <h1>Side-by-Side Plan Comparison</h1>
              <p className="workspace-subtitle">
                Compare immutable original and cost-shock replanning outcomes
                across verified runs.
              </p>
            </div>
          </div>
          <section className="panel">
            <VerificationGate status={verificationStatus} />
            <EmptyState
              title="No verified plans to compare"
              description="Select or generate two verified plans to inspect immutable plan IDs, solver statuses, and verified deltas."
              badge={<ProvenanceBadge kind="unavailable" />}
            />
          </section>
        </>
      )}
    </AppShell>
  );
}
