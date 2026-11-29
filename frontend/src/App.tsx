import { useCallback, useEffect, useRef, useState } from 'react';
import MapWorkspace from './components/MapWorkspace';
import { PhasingWorkspace } from './components/phasing/PhasingWorkspace';
import { FinanceWorkspace } from './components/finance/FinanceWorkspace';
import { SocialWorkspace } from './components/social/SocialWorkspace';
import { ComparisonWorkspace } from './components/comparison/ComparisonWorkspace';
import { SpatialWorkspace } from './components/spatial/SpatialWorkspace';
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
import { api, type Preset, type ScenarioSummary } from './services/api';
import { planningService } from './services/planningService';
import { compareReplan, type PlanComparison } from './domain/comparison';
import type {
  OptimizationJob,
  PlanResult,
  VerificationReport,
} from './domain/planning';

export default function App() {
  const { theme, toggleTheme } = useTheme();
  const [workspace, setWorkspace] = useState<WorkspaceId>('overview');

  const [health, setHealth] = useState<{ schema_version?: string } | null>(null);
  const [scenarios, setScenarios] = useState<ScenarioSummary[]>([]);
  const [scenario, setScenario] = useState('');
  const [configuredScenario, setConfiguredScenario] = useState('');
  const [periodMonths, setPeriodMonths] = useState(6);
  const [preset, setPreset] = useState<Preset>('balanced');
  const [capital, setCapital] = useState(100000000);
  const [crews, setCrews] = useState(2);
  const [standard, setStandard] = useState(100);
  const [accessible, setAccessible] = useState(10);
  const [livelihood, setLivelihood] = useState(20);
  const [horizon, setHorizon] = useState(8);
  const [job, setJob] = useState<OptimizationJob | null>(null);
  const [state, setState] = useState('READY');
  const [error, setError] = useState('');
  const [apiUp, setApiUp] = useState(false);
  const [loading, setLoading] = useState(true);
  const [plan, setPlan] = useState<PlanResult | null>(null);
  const [comparison, setComparison] = useState<PlanComparison | null>(null);
  const [verification, setVerification] = useState<VerificationReport | null>(
    null
  );
  const [shockPeriod, setShockPeriod] = useState(2);
  const timer = useRef<number | null>(null);
  const generationRef = useRef(0);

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
      generationRef.current += 1;
      if (timer.current !== null) {
        clearTimeout(timer.current);
        timer.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!scenario) return;
    let live = true;
    api.scenario(scenario).then((defaults) => {
      if (!live) return;
      if (defaults.scenario_id !== scenario) throw new Error('The backend returned another scenario.');
      setCapital(defaults.initial_capital_inr);
      setCrews(defaults.max_parallel_crews);
      setStandard(defaults.starter_housing.standard);
      setAccessible(defaults.starter_housing.accessible);
      setLivelihood(defaults.starter_housing.livelihood);
      setHorizon(defaults.horizon_periods);
      setPeriodMonths(defaults.period_months);
      setShockPeriod(Math.min(2, defaults.horizon_periods - 1));
      setConfiguredScenario(scenario);
    }).catch((reason: unknown) => {
      if (live) setError(reason instanceof Error ? reason.message : 'Could not load scenario defaults.');
    });
    return () => { live = false; };
  }, [scenario]);

  function selectScenario(scenarioId: string) {
    setScenario(scenarioId);
    setConfiguredScenario('');
    setJob(null);
    setPlan(null);
    setVerification(null);
    setComparison(null);
    setError('');
    setState('READY');
  }

  const poll = useCallback(
    async (id: string, scenarioId: string, token: number, original?: PlanResult) => {
      if (token !== generationRef.current) return;
      try {
        const next = await planningService.getJob(id, scenarioId);
        if (token !== generationRef.current) return;
        setJob(next);
        if (next.status === 'QUEUED' || next.status === 'RUNNING') {
          setState(next.status);
          timer.current = window.setTimeout(
            () => void poll(id, scenarioId, token, original),
            2500
          );
          return;
        }
        if (next.status === 'FAILED') {
          setState('FAILED');
          setError(next.error || 'The job failed. No plan was produced.');
          return;
        }
        if (next.status === 'SUCCEEDED') {
          if (next.solverOutcome === 'INFEASIBLE') {
            setState('INFEASIBLE');
            setError('The solver proved the configured scenario infeasible.');
            return;
          }
          if (
            next.solverOutcome === 'UNKNOWN' ||
            next.solverOutcome === 'MODEL_INVALID'
          ) {
            setState(next.solverOutcome);
            setError(
              `Solver status is ${next.solverOutcome}. This is not an infeasibility verdict.`
            );
            return;
          }
          if (!next.planId) {
            setState('FAILED');
            setError('The completed job did not return a plan identifier.');
            return;
          }
          const [candidate, report] = await Promise.all([
            planningService.getPlan(next.planId),
            planningService.getVerification(next.planId),
          ]);
          if (token !== generationRef.current) return;
          if (candidate.scenarioId !== scenarioId) {
            throw new Error('The returned plan belongs to another scenario.');
          }
          setVerification(report);
          if (report.status !== 'verified') {
            setPlan(null);
            setState('FAILED');
            setError('The returned plan could not be verified for this scenario.');
            return;
          }
          setPlan(candidate);
          setComparison(original ? compareReplan(original, candidate) : null);
          setState('VERIFIED');
          return;
        }
        setState('FAILED');
        setError(`Unexpected job status: ${String(next.status)}`);
      } catch (e) {
        if (token !== generationRef.current) return;
        setState('FAILED');
        setError(
          e instanceof Error ? e.message : 'Unable to retrieve job status.'
        );
      }
    },
    []
  );

  async function run() {
    if (configuredScenario !== scenario) return;
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    const token = ++generationRef.current;
    setError('');
    setPlan(null);
    setComparison(null);
    setVerification(null);
    setState('SUBMITTING');
    try {
      const created = await planningService.startOptimization(scenario, {
        scenario_id: scenario,
        preset,
        overrides: {
          initial_capital_inr: capital,
          max_parallel_crews: crews,
          starter_housing: { standard, accessible, livelihood },
          horizon_periods: horizon,
        },
      });
      if (token !== generationRef.current) return;
      setJob(created);
      void poll(created.jobId, created.scenarioId, token);
    } catch (e) {
      if (token !== generationRef.current) return;
      setState('FAILED');
      setError(
        e instanceof Error ? e.message : 'Optimization request failed.'
      );
    }
  }

  async function stress() {
    if (!job?.planId || !plan || plan.parentPlanId || verification?.status !== 'verified') return;
    const original = plan;
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    const token = ++generationRef.current;
    setError('');
    setPlan(null);
    setComparison(null);
    setVerification(null);
    setState('SUBMITTING');
    try {
      const created = await planningService.startReplan(
        job.planId,
        job.scenarioId,
        {
          schema_version: '1.0',
          plan_id: job.planId,
          disruption: {
            type: 'construction_cost_increase',
            effective_period: shockPeriod,
            increase_basis_points: 2500,
          },
          preset,
        }
      );
      if (token !== generationRef.current) return;
      setJob(created);
      void poll(created.jobId, created.scenarioId, token, original);
    } catch (e) {
      if (token !== generationRef.current) return;
      setState('FAILED');
      setError(
        e instanceof Error ? e.message : 'Replanning request failed.'
      );
    }
  }

  const busy =
    state === 'SUBMITTING' || state === 'QUEUED' || state === 'RUNNING';

  const verificationStatus: VerificationStatus =
    verification?.status ?? 'unavailable';
  const selectedDatasetKind = scenarios.find((item) => item.scenario_id === scenario)?.dataset_kind;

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
              <h1>Rebuild cities. Preserve communities.</h1>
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
                        disabled={busy}
                        onChange={(e) => selectScenario(e.target.value)}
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
                        type="number"
                        min="0"
                        max="1000000000000000"
                        step="1"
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
                        {horizon} periods / {horizon * periodMonths} months
                      </strong>
                      <input
                        type="range"
                        min="1"
                        max="32"
                        value={horizon}
                        onChange={(e) => setHorizon(Number(e.target.value))}
                      />
                    </label>

                    <button
                      type="button"
                      className="btn-primary"
                      disabled={!apiUp || busy || !scenario || configuredScenario !== scenario}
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
                  <button className="btn-secondary" type="button" onClick={() => setWorkspace('spatial')}>
                    Inspect map sources
                  </button>
                </div>
                <div className="provenance-row">
                  <span>Household assumptions</span>
                  <ProvenanceBadge
                    kind={selectedDatasetKind === 'synthetic' ? 'synthetic' : 'estimated'}
                    label={selectedDatasetKind === 'synthetic' ? 'Synthetic scenario' : 'Scenario-configured'}
                  />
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
                      <code>{job.jobId}</code>
                    </div>
                    <div>
                      <small>JOB STATE</small>
                      <strong>{job.status}</strong>
                    </div>
                    <div>
                      <small>SOLVER STATE</small>
                      <strong>{job.solverOutcome ?? 'PENDING'}</strong>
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
                    <strong>Plan passed independent verification</strong>
                    <p>
                      Review construction periods, financial results, and household figures
                      in the plan workspaces.
                    </p>
                    {!plan.parentPlanId && <><label className="field-label">
                      Effective period
                      <input
                        type="number"
                        min="0"
                        max={Math.max(0, (plan.phasing.horizonPeriods.value ?? horizon) - 1)}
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
                    </button></>}
                    {comparison && (
                      <button type="button" className="btn-secondary" onClick={() => setWorkspace('compare')}>
                        Compare with original plan
                      </button>
                    )}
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
                      ? 'Independent verification'
                      : 'Awaiting verified plan'
                  }
                  message="The plan uses the optimizer schedule and independently replayed financial and housing results."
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

      {workspace === 'spatial' && <SpatialWorkspace theme={theme} />}

      {workspace === 'phasing' && (
        <PhasingWorkspace
          verificationStatus={verificationStatus}
          activeJobId={job?.jobId ?? null}
          plan={plan}
        />
      )}

      {workspace === 'finance' && (
        <FinanceWorkspace
          verificationStatus={verificationStatus}
          activeJobId={job?.jobId ?? null}
          plan={plan}
        />
      )}

      {workspace === 'social' && (
        <SocialWorkspace
          verificationStatus={verificationStatus}
          activeJobId={job?.jobId ?? null}
          plan={plan}
        />
      )}

      {workspace === 'compare' && (
        <ComparisonWorkspace
          verificationStatus={verificationStatus}
          activeJobId={job?.jobId ?? null}
          comparison={comparison}
        />
      )}
    </AppShell>
  );
}
