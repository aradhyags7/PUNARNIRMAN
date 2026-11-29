import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { api, type Preset, type ScenarioSummary } from './services/api';
import { Comparison, Feasibility, PlanOverview } from './workspace/Results';
import { defaultLayers, layerLabels, loadStudy, StudyMap, type Layer, type StudyData } from './workspace/StudyMap';
import { Timeline } from './workspace/Timeline';
import { planGeometry, sceneModes, type SceneMode, type SceneView } from './workspace/twinModel';
import { markPeriodRequested } from './workspace/sceneProfile';
import { DemoGuide } from './workspace/DemoGuide';
import {
  DHARAVI_SCENARIO, number, phaseAt, readVerifiedPlan, rupees, totalHousing,
  type Diagnostics, type Housing, type Phase, type Plan, type Report, type ScenarioData, type Selection, type VerifiedPlan,
} from './workspace/model';

const housingFields = ['standard', 'accessible', 'livelihood'] as const;
type View = 'workspace' | 'compare' | 'report';
type Config = { capital: number; crews: number; horizon: number; starter: Housing };
type Replan = { original: VerifiedPlan; effective: number };

function initialConfig(scenario: ScenarioData): Config {
  return { capital: scenario.initial_capital_inr, crews: scenario.max_parallel_crews,
    horizon: scenario.horizon_periods, starter: scenario.starter_housing };
}

const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

export default function App() {
  const [view, setView] = useState<View>('workspace');
  const [scenarios, setScenarios] = useState<ScenarioSummary[]>([]);
  const [scenarioId, setScenarioId] = useState('');
  const [scenario, setScenario] = useState<ScenarioData | null>(null);
  const [config, setConfig] = useState<Config | null>(null);
  const [preset, setPreset] = useState<Preset>('balanced');
  const [study, setStudy] = useState<StudyData | null>(null);
  const [sceneMode, setSceneMode] = useState<SceneMode>('massing');
  const [sceneView, setSceneView] = useState<SceneView>('before');
  const [splitCompare, setSplitCompare] = useState(false);
  const [guideStep, setGuideStep] = useState<number | null>(null);
  const [layers, setLayers] = useState(defaultLayers);
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [tool, setTool] = useState<'scenario' | 'layers'>('scenario');
  const [selected, setSelected] = useState<Selection | null>(null);
  const [status, setStatus] = useState('Connecting to planning service');
  const [connectionFailed, setConnectionFailed] = useState(false);
  const [cachedSnapshotMode, setCachedSnapshotMode] = useState(false);
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const [diagnostics, setDiagnostics] = useState<Diagnostics | null>(null);
  const [rejected, setRejected] = useState<Report | null>(null);
  const [original, setOriginal] = useState<VerifiedPlan | null>(null);
  const [revised, setRevised] = useState<VerifiedPlan | null>(null);
  const [showRevised, setShowRevised] = useState(false);
  const [shockPeriod, setShockPeriod] = useState(2);
  const [appliedShockPeriod, setAppliedShockPeriod] = useState(2);
  const [period, setPeriod] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const request = useRef<AbortController>();
  const configurationForm = useRef<HTMLFormElement>(null);
  const displayed = showRevised && revised ? revised : original;
  const plan = displayed?.plan ?? null;
  const twin = useMemo(() => planGeometry(plan, study?.twin ?? null), [plan, study?.twin]);
  const last = (plan?.period_states.length ?? 1) - 1;
  const monthSize = plan?.period_months ?? scenario?.period_months ?? 6;
  const blocks = study?.blocks.status === 'loaded' ? study.blocks.data.features : undefined;

  useEffect(() => {
    const controller = new AbortController();
    void loadStudy(controller.signal).then((data) => { if (!controller.signal.aborted) setStudy(data); });
    setConnectionFailed(false);
    setCachedSnapshotMode(false);
    setIssue('');
    setStatus('Connecting to planning service');
    api.health().then(() => api.scenarios()).then((entries) => {
      if (controller.signal.aborted) return;
      setScenarios(entries);
      setScenarioId(entries.find((entry) => entry.scenario_id === DHARAVI_SCENARIO)?.scenario_id ?? entries[0]?.scenario_id ?? '');
      setStatus(entries.length ? 'Loading scenario' : 'No published scenarios');
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setConnectionFailed(true);
        setStatus('API unavailable');
        setIssue((error instanceof Error ? error.message : String(error)) + ' Start the local services with python scripts/dev.py --smoke, then retry.');
      }
    });
    return () => { controller.abort(); request.current?.abort(); };
  }, [connectionAttempt]);

  useEffect(() => {
    if (!scenarioId || cachedSnapshotMode) return;
    let live = true;
    api.scenario(scenarioId).then((data) => {
      if (!live) return;
      if (data.scenario_id !== scenarioId) throw new Error('The API returned a different scenario.');
      setScenario(data);
      setConfig(initialConfig(data));
      setShockPeriod(Math.min(2, data.horizon_periods - 1));
      setStatus('Ready to optimize');
    }).catch((error: unknown) => {
      if (live) { setStatus('Scenario unavailable'); setIssue(String(error)); }
    });
    return () => { live = false; };
  }, [scenarioId]);

  useEffect(() => {
    if (!playing || !plan) return;
    if (period >= last) { setPlaying(false); return; }
    const timer = window.setTimeout(() => { markPeriodRequested(); setPeriod(period + 1); }, 1120 / speed);
    return () => window.clearTimeout(timer);
  }, [playing, period, last, plan, speed]);

  const orderedIds = useMemo(() => (blocks ?? []).flatMap((block) =>
    typeof block.properties?.block_id === 'string' ? [block.properties.block_id] : []).sort(), [blocks]);
  const modelled = useMemo(() => new Set(scenario?.blocks.flatMap((block) =>
    block.land_status === 'scenario_approved' && block.geometry_id ? [block.geometry_id] : []) ?? []), [scenario]);
  const phases = useMemo(() => {
    const result = new Map<string, Phase>();
    if (!plan || sceneView === 'before') return result;
    for (const item of plan.schedule) {
      const geometryId = plan.block_details?.[item.block_id]?.geometry_id ??
        scenario?.blocks.find((block) => block.block_id === item.block_id)?.geometry_id;
      if (geometryId) result.set(geometryId, phaseAt(item, period));
    }
    return result;
  }, [plan, period, scenario, sceneView]);

  function selectScenario(next: string) {
    request.current?.abort();
    setScenarioId(next); setScenario(null); setConfig(null); setSelected(null);
    setOriginal(null); setRevised(null); setShowRevised(false); setSplitCompare(false);
    setPlaying(false); setPeriod(0); setIssue(''); setRejected(null); setDiagnostics(null);
    setSceneView('before');
    setStatus('Loading scenario');
  }

  function selectFeature(selection: Selection | null) {
    setSelected(selection);
    if (selection) setRightOpen(true);
  }

  function navigate(next: View) { setPlaying(false); setView(next); }
  function changePeriod(next: number) {
    if (next !== period) markPeriodRequested();
    setPlaying(false); setSplitCompare(false); setSceneView('phase'); setPeriod(next);
  }

  function changeSceneView(next: SceneView) {
    setPlaying(false);
    setSplitCompare(false);
    setSceneView(next);
    if (next === 'final' && plan) setPeriod(Math.min(plan.metrics.makespan_periods, last));
    if (next === 'before' && selected?.kind === 'proposed') setSelected(null);
  }

  function changeGuideStep(index: number) {
    setGuideStep(index);
    if (index === 6) {
      navigate('compare');
      return;
    }
    if (index === 8) {
      navigate('report');
      return;
    }
    navigate('workspace');
    if (index === 0 || index === 1) {
      setSceneMode(index === 0 && study?.satellite.status === 'loaded' ? 'satellite' : 'massing');
      changeSceneView('before');
    } else if (index === 2 || index === 3 || index === 7) {
      setSplitCompare(false);
      setLeftOpen(true);
      setTool('scenario');
    } else if (index === 4 && plan) {
      setSceneMode('construction');
      changePeriod(0);
    } else if (index === 5 && plan) {
      setSceneMode('massing');
      setSceneView('final');
      setSplitCompare(true);
    }
  }

  async function solvePlan(replan?: Replan) {
    if (!scenario || !config || busy) return;
    const controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    const { signal } = controller;
    setIssue(''); setDiagnostics(null); setRejected(null);
    setBusy(true); setPlaying(false); setStatus('Submitting');
    if (!replan) {
      setOriginal(null); setRevised(null); setShowRevised(false); setPeriod(0);
      setSceneView('before');
    }
    try {
      const submitted = replan ? await api.replan(replan.original.plan.plan_id, {
        schema_version: '1.0', plan_id: replan.original.plan.plan_id, preset: replan.original.plan.preset,
        disruption: { type: 'construction_cost_increase', effective_period: replan.effective, increase_basis_points: 2500 },
      }, signal) : await api.optimize({ scenario_id: scenario.scenario_id, preset,
        overrides: { initial_capital_inr: config.capital, max_parallel_crews: config.crews,
          starter_housing: config.starter, horizon_periods: config.horizon } }, signal);
      const deadline = Date.now() + 150_000;
      while (Date.now() < deadline && !controller.signal.aborted) {
        const job = await api.job(submitted.job_id, signal);
        if (controller.signal.aborted) return;
        if (job.status === 'QUEUED' || job.status === 'RUNNING') {
          setStatus(job.status === 'QUEUED' ? 'Queued' : 'Running optimizer and verification');
          await wait(750);
          continue;
        }
        if (job.status === 'FAILED') {
          if (job.error?.includes('verifier rejected')) {
            const report = await api.jobVerification(job.job_id, signal) as Report;
            if (controller.signal.aborted) return;
            setRejected(report); setStatus('Verification failed'); setIssue(job.error);
            setView('report');
            return;
          }
          throw new Error(job.error ?? 'The optimization job failed.');
        }
        if (job.solver_status === 'INFEASIBLE' || job.solver_status === 'UNKNOWN') {
          const outcome = await api.jobResult(job.job_id, signal) as { diagnostics?: Diagnostics | null };
          if (controller.signal.aborted) return;
          setDiagnostics(outcome.diagnostics ?? null);
          setStatus(job.solver_status === 'INFEASIBLE' ? 'Infeasible' : 'Unknown');
          setIssue(job.solver_status === 'INFEASIBLE'
            ? 'The solver proved that the configured constraints cannot all be satisfied.'
            : 'The solver did not find a feasible plan within its search budget.');
          return;
        }
        if (!job.plan_id) throw new Error('The completed job did not publish a plan.');
        const [rawPlan, rawReport] = await Promise.all([api.plan(job.plan_id, signal), api.verification(job.plan_id, signal)]);
        if (controller.signal.aborted) return;
        const verified = readVerifiedPlan(rawPlan, rawReport, job.plan_id, scenario.scenario_id);
        if (replan) {
          if (verified.plan.parent_plan_id !== replan.original.plan.plan_id) throw new Error('The replan does not match its original plan.');
          setRevised(verified); setShowRevised(true); setAppliedShockPeriod(replan.effective); setView('compare');
        } else {
          setOriginal(verified);
          setShockPeriod(Math.min(2, verified.plan.period_states.length - 2));
        }
        setSceneView('phase');
        setStatus(verified.plan.solver_status === 'OPTIMAL' ? 'Optimal · independently verified' : 'Feasible · independently verified');
        setPeriod(0);
        return;
      }
      if (!controller.signal.aborted) {
        setStatus('Polling timed out'); setIssue(`The job is still being handled by the service. Job ${submitted.job_id}.`);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setStatus('Operational error'); setIssue(error instanceof Error ? error.message : 'The planning service could not complete the request.');
      }
    } finally {
      if (request.current === controller && !controller.signal.aborted) setBusy(false);
    }
  }

  async function loadCachedSnapshot() {
    try {
      setBusy(true);
      const response = await fetch('/data/demo_snapshot_v1.json');
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const snap = await response.json() as {
        snapshot_id: string;
        shock_period: number;
        scenario: ScenarioData;
        original: { plan: Plan; report: Report };
        revised: { plan: Plan; report: Report };
      };
      const origVerified = readVerifiedPlan(snap.original.plan, snap.original.report, snap.original.plan.plan_id, snap.scenario.scenario_id);
      const revVerified = readVerifiedPlan(snap.revised.plan, snap.revised.report, snap.revised.plan.plan_id, snap.scenario.scenario_id);
      setScenarios([{ scenario_id: snap.scenario.scenario_id, name: `${snap.scenario.name} (cached snapshot)`, dataset_kind: snap.scenario.dataset_kind }]);
      setScenarioId(snap.scenario.scenario_id);
      setScenario(snap.scenario);
      setConfig(initialConfig(snap.scenario));
      setOriginal(origVerified);
      setRevised(revVerified);
      setShowRevised(false);
      setShockPeriod(snap.shock_period);
      setAppliedShockPeriod(snap.shock_period);
      setPeriod(0);
      setSceneView('phase');
      setCachedSnapshotMode(true);
      setConnectionFailed(false);
      setIssue(`Loaded immutable cached snapshot (${snap.snapshot_id}). Live optimization API is offline.`);
      setStatus('Cached verified snapshot · API offline');
    } catch {
      setIssue('Could not load cached demonstration snapshot.');
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) { event.preventDefault(); void solvePlan(); }
  const guideAction = guideStep === 3
    ? { label: 'Run optimizer', disabled: !scenario || busy, invoke: () => configurationForm.current?.requestSubmit() }
    : guideStep === 4
      ? { label: 'Play timeline', disabled: !plan || playing, invoke: () => { setSplitCompare(false); setSceneView('phase'); setPlaying(true); } }
      : guideStep === 7
        ? { label: 'Run cost shock', disabled: !original || busy, invoke: () => { if (original) void solvePlan({ original, effective: shockPeriod }); } }
        : undefined;

  return (
    <div className="application">
      <header className="masthead">
        <div className="identity"><span className="brand-mark" aria-hidden="true"><i/><i/><i/><i/></span><strong>PUNARNIRMAN</strong><span className="identity-divider" /><span>Dharavi, Mumbai</span></div>
        <nav aria-label="Planning workspace">
          <button aria-current={view === 'workspace' ? 'page' : undefined} onClick={() => navigate('workspace')}>Workspace</button>
          <button aria-current={view === 'compare' ? 'page' : undefined} onClick={() => navigate('compare')}>Compare</button>
          <button aria-current={view === 'report' ? 'page' : undefined} onClick={() => navigate('report')}>Report</button>
        </nav>
        <div className="header-actions">
          <div className="header-status" role="status"><i className={busy ? 'working' : plan ? 'positive' : ''} />{status}</div>
          <button className="quiet" aria-expanded={guideStep !== null}
            onClick={() => guideStep !== null ? setGuideStep(null) : changeGuideStep(0)}>Demo guide</button>
        </div>
      </header>
      {guideStep !== null && <DemoGuide index={guideStep} action={guideAction} onChange={changeGuideStep} onClose={() => setGuideStep(null)} />}
      <main className="app-body">
        <div hidden={view !== 'workspace'} className="workspace">
          <div className="study-strip">
            <div><h1>Kumbhar Wada study</h1><p>Redevelopment planning workspace</p></div>
            <div className="study-tools">
              <button className="secondary" aria-pressed={leftOpen} onClick={() => setLeftOpen(!leftOpen)}>Controls</button>
              <button className="secondary" aria-pressed={rightOpen} onClick={() => setRightOpen(!rightOpen)}>Inspector</button>
            </div>
          </div>
          <div className={`workbench${leftOpen ? ' has-left' : ''}${rightOpen ? ' has-right' : ''}`}>
            {leftOpen && <aside className="rail left-rail" aria-label="Study controls">
              <div className="rail-tabs">
                <button aria-pressed={tool === 'scenario'} onClick={() => setTool('scenario')}>Scenario</button>
                <button aria-pressed={tool === 'layers'} onClick={() => setTool('layers')}>Map layers</button>
              </div>
              <div className="rail-content">
              {tool === 'scenario' ? <>
                <section className="rail-section">
                  <label className="field">Study scenario
                    <select value={scenarioId} disabled={busy || !scenarios.length} onChange={(event) => selectScenario(event.target.value)}>
                      {!scenarios.length && <option value="">Scenarios unavailable</option>}
                      {scenarios.map((entry) => <option key={entry.scenario_id} value={entry.scenario_id}>{entry.name}</option>)}
                    </select>
                  </label>
                  {scenario?.dataset_kind === 'synthetic' && <p className="subtle scenario-note">Synthetic planning inputs{scenarioId === DHARAVI_SCENARIO ? ' · published Dharavi geography' : ' · no Dharavi map linkage'}</p>}
                  {scenarioId === DHARAVI_SCENARIO && <p className="subtle">Eligibility is hypothetical. Starter housing has no published location.</p>}
                </section>
                {scenario && config && <form ref={configurationForm} id="planning-config" onSubmit={onSubmit} className="rail-section options">
                  <h2>Planning parameters</h2>
                  <label className="field">Initial capital <span>{rupees(config.capital)}</span>
                    <input type="number" min="0" max="1000000000000000" step="1" value={config.capital} required disabled={busy}
                      onChange={(event) => setConfig({ ...config, capital: Number(event.target.value) })} />
                  </label>
                  <div className="two-fields">
                    <label className="field">Crews<input type="number" min="1" step="1" value={config.crews} disabled={busy}
                      onChange={(event) => setConfig({ ...config, crews: Number(event.target.value) })} /></label>
                    <label className="field">Horizon<input type="number" min="1" max="32" step="1" value={config.horizon} disabled={busy}
                      onChange={(event) => setConfig({ ...config, horizon: Number(event.target.value) })} /></label>
                  </div>
                  <p className="subtle">Horizon in {scenario.period_months}-month periods</p>
                  <fieldset className="housing-options"><legend>Starter homes</legend>
                    {housingFields.map((key) => <label className="field capitalized" key={key}>{key}
                      <input type="number" min="0" step="1" value={config.starter[key]} disabled={busy}
                        onChange={(event) => setConfig({ ...config, starter: { ...config.starter, [key]: Number(event.target.value) } })} />
                    </label>)}
                  </fieldset>
                  <label className="field">Optimization strategy
                    <select value={preset} disabled={busy} onChange={(event) => setPreset(event.target.value as Preset)}>
                      <option value="balanced">Balanced</option><option value="cost">Lowest cost</option><option value="time">Fastest completion</option>
                    </select>
                  </label>
                  <details className="source-details"><summary>Construction assumptions</summary>
                    <p>{scenario.blocks.filter((block) => block.required_redevelopment).length} required blocks. Construction is paid at start. Sales are received {scenario.finance_policy.sale_revenue_lag_periods} period(s) after completion.</p>
                    {scenario.provenance.map((entry) => <p key={entry.id}><strong>{entry.source_name}</strong><br />{entry.method}</p>)}
                  </details>
                </form>}
                {original && <section className="rail-section stress-controls">
                  <h2>Cost stress test</h2>
                  <label className="field">Effective period<input type="number" min="0"
                    max={original.plan.period_states.length - 2} step="1" value={shockPeriod} disabled={busy}
                    onChange={(event) => setShockPeriod(Math.max(0, Math.min(original.plan.period_states.length - 2, Number(event.target.value))))} />
                  </label>
                </section>}
              </> : <section className="rail-section layer-controls">
                <h2>Rendering mode</h2>
                <div className="segmented">
                  {(Object.keys(sceneModes) as SceneMode[]).map((mode) => (
                    <button key={mode} aria-pressed={sceneMode === mode} disabled={mode === 'satellite' && study?.satellite.status !== 'loaded'}
                      onClick={() => setSceneMode(mode)}>{sceneModes[mode]}</button>
                  ))}
                </div>
                {study?.satellite.status === 'loaded' ? <p className="subtle">Sentinel-2 at 10 m resolution. Footprint detail comes from the vector layer.</p> : <p className="subtle">Satellite imagery unavailable. Published street and footprint layers are used.</p>}
                <h2>Overlays</h2>
                {(Object.keys(layerLabels) as Layer[]).map((key) => {
                  const asset = key === 'blocks' || key === 'buildings' || key === 'roads' ? study?.[key] : null;
                  const missing = key === 'facilities' || (asset !== null && asset?.status !== 'loaded');
                  return <label className="toggle" key={key}>
                    <input type="checkbox" checked={!missing && layers[key]} disabled={missing}
                      onChange={() => setLayers((current) => ({ ...current, [key]: !current[key] }))} />
                    <span>{layerLabels[key]}{missing && <small> · unavailable</small>}</span>
                  </label>;
                })}
                <details className="source-details"><summary>Sources and limitations</summary>
                  <p>Historical Kumbhar Wada cluster geometry defines this provisional study area. Redevelopment blocks are computational partitions.</p>
                  <p>Contains modified Copernicus Sentinel data. Building detections come from Google Open Buildings V3. Existing heights use an illustrative 4 m assumption. Road geometry is © OpenStreetMap contributors.</p>
                  <p>Proposed envelopes use the selected configuration’s height and floor area. Setbacks, spacing and road buffers are concept rules.</p>
                </details>
              </section>}
              </div>
              {tool === 'scenario' && config && <div className="rail-footer">
                <button form="planning-config" type="submit" className="primary" disabled={busy || cachedSnapshotMode}>{busy ? 'Processing…' : cachedSnapshotMode ? 'Live API offline (cached)' : 'Generate plan'}</button>
                {original && !cachedSnapshotMode && <button className="secondary" disabled={busy} onClick={() => void solvePlan({ original, effective: shockPeriod })}>Replan with +25% cost</button>}
                {original && cachedSnapshotMode && <button type="button" className="secondary" onClick={() => { setShowRevised(!showRevised); setPeriod(0); setSceneView('phase'); }}>{showRevised ? 'Show cached original' : 'Compare cached +25% shock'}</button>}
              </div>}
            </aside>}
            <StudyMap study={study} mode={sceneMode} view={sceneView} period={period} lastPeriod={last} speed={speed}
              twinPlan={twin} planReady={!!plan} layers={layers} phases={phases} modelled={modelled}
              selected={selected} splitCompare={splitCompare} onSplitCompare={setSplitCompare}
              onSelect={selectFeature} onMode={setSceneMode} onView={changeSceneView} />
            {rightOpen && <PlanOverview study={study} scenario={scenario} plan={plan} report={displayed?.report ?? null}
              period={period} monthSize={monthSize} orderedIds={orderedIds} selection={selected}
              twin={twin} sceneView={sceneView} onSelectPeriod={changePeriod} onSelect={selectFeature} onReport={() => navigate('report')} />}
          </div>
          {issue && <div className="workspace-issue" role="alert"><span>{issue}</span> <span className="button-row">{connectionFailed ? <>
            <button className="text-action" onClick={() => void loadCachedSnapshot()}>Load cached verified demo</button>
            <button className="text-action" onClick={() => setConnectionAttempt((attempt) => attempt + 1)}>Retry connection</button>
          </> : cachedSnapshotMode ? (
            <button className="text-action" onClick={() => setConnectionAttempt((attempt) => attempt + 1)}>Reconnect live API</button>
          ) : (
            <button className="text-action" onClick={() => navigate('report')}>View report</button>
          )}</span></div>}
          <Timeline plan={plan} period={period} monthSize={monthSize} playing={playing} speed={speed}
            selected={selected} orderedIds={orderedIds} onPeriod={changePeriod} onPlay={() => {
              if (!playing && period >= last) setPeriod(0);
              setSplitCompare(false);
              setSceneView('phase');
              setPlaying(!playing);
            }} onSpeed={setSpeed} onSelect={selectFeature} />
        </div>
        {view === 'compare' && <Comparison original={original?.plan ?? null} revised={revised?.plan ?? null}
          orderedIds={orderedIds}
          shockPeriod={appliedShockPeriod} onExplore={(entry: Plan) => {
            setShowRevised(entry.plan_id === revised?.plan.plan_id);
            setPeriod(0); setSplitCompare(false); setSceneView('phase'); setSelected(null);
            setIssue(''); setDiagnostics(null); setRejected(null);
            setStatus(entry.solver_status === 'OPTIMAL' ? 'Optimal · independently verified' : 'Feasible · independently verified');
            navigate('workspace');
          }} />}
        {view === 'report' && <Feasibility plan={displayed?.plan ?? null} report={issue ? rejected : displayed?.report ?? null} diagnostics={diagnostics} failed={issue} />}
      </main>
    </div>
  );
}
