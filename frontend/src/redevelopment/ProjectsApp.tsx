import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { number, rupees } from '../workspace/model';
import demoData from './demo.json';
import { ProjectMap } from './ProjectMap';
import { ReviewPanel } from './ReviewPanel';
import { PlanPanel } from './PlanPanel';
import { loadCachedDemo, PlanningConnectionError, requestProject } from './api';
import { readReviewDraft, saveReviewDraft, siteKey, type SiteInspections } from './reviewDraft';
import { markPeriodRequested } from '../workspace/sceneProfile';
import { total, type Boundary, type Candidate, type Facts, type Job, type Plan, type Point,
  type Project, type ProjectSummary, type Review, type SiteInspection } from './contracts';
import './projects.css';

const demo = demoData as unknown as { name: string; boundary: Boundary; target: number; review: Review };
const steps = ['Area', 'Geography', 'Blocks', 'Transit housing', 'Configuration', 'Optimize', 'Verification', 'Digital twin'];
const strategies = { balanced: 'Balanced', lowest_cost: 'Lowest cost', fastest: 'Fastest completion', resident_first: 'Resident first' };
const noCandidates: Candidate[] = [];
const noPoints: Point[] = [];
const cachedProjectId = 'cached-dharavi';
const reviewSteps = { transit: 'Transit sites', households: 'Households', assumptions: 'Assumptions', scenario: 'Configurations' };
type Draft = { edits: Point[][]; index: number };
type History = { id: string; project_version: number; strategy: string; parent_id?: string }[];
type Snapshot = Pick<Project, 'name' | 'boundary' | 'facts' | 'assets' | 'review' | 'prepared'> &
  Pick<Plan, 'solver' | 'schedule' | 'verification' | 'baseline'> & { kind: string; version: string };

function geometryFrom(text: string): Boundary {
  const input = text.trim();
  if (/^[{\[]/.test(input)) {
    const raw = JSON.parse(input);
    const geometry = raw.type === 'Feature' ? raw.geometry :
      raw.type === 'FeatureCollection' && raw.features.length === 1 ? raw.features[0].geometry : raw;
    if (geometry?.type === 'Polygon' || geometry?.type === 'MultiPolygon') return geometry;
    throw new Error('Import a Polygon, MultiPolygon or a GeoJSON collection containing one of those features.');
  }
  const points = input.split(/\r?\n/).filter(Boolean).map(line => {
    const coordinates = line.trim().split(/[,\s]+/).map(Number);
    if (coordinates.length !== 2 || coordinates.some(value => !Number.isFinite(value))) throw new Error('Enter longitude, latitude on each line.');
    return coordinates as Point;
  });
  if (points.length < 3) throw new Error('At least three vertices are required.');
  const last = points.at(-1)!;
  const first = points[0];
  if (last[0] !== first[0] || last[1] !== first[1]) points.push(first);
  return { type: 'Polygon', coordinates: [points] };
}

function draftPolygon(points: Point[]): Boundary {
  if (points.length < 3) throw new Error('Use at least three boundary points.');
  const ring = points.map(([x, y]) => [Number(x.toFixed(7)), Number(y.toFixed(7))]);
  return { type: 'Polygon', coordinates: [[...ring, ring[0]]] };
}

function blankReview(project: Project): Review {
  return {
    ...demo.review, rate_source: '',
    sites: [],
    households: Object.fromEntries((project.assets?.blocks.features ?? []).map(block => [String(block.id), {
      counts: { standard: 0, accessible: 0, livelihood: 0 }, evidence: 'planner', source: '', eligible: false,
    }])),
  };
}

export default function ProjectsApp() {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [project, setProject] = useState<Project | null>(null);
  const [history, setHistory] = useState<History>([]);
  const [name, setName] = useState('');
  const [draw, setDraw] = useState<'boundary' | 'site' | null>(null);
  const [editingSite, setEditingSite] = useState<number | null>(null);
  const [draft, setDraft] = useState<Draft>({ edits: [[]], index: 0 });
  const [boundary, setBoundary] = useState<Boundary | null>(null);
  const [facts, setFacts] = useState<Facts | null>(null);
  const [coordinates, setCoordinates] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [search, setSearch] = useState('');
  const [locations, setLocations] = useState<{ label: string; latitude: number; longitude: number }[]>([]);
  const [center, setCenter] = useState<Point | null>(null);
  const [target, setTarget] = useState(3);
  const [review, setReview] = useState<Review | null>(null);
  const [reviewDirty, setReviewDirty] = useState(false);
  const [inspections, setInspections] = useState<SiteInspections>({});
  const [concept, setConcept] = useState(false);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [selected, setSelected] = useState('');
  const [previousPlan, setPreviousPlan] = useState<Plan | null>(null);
  const [period, setPeriod] = useState(0);
  const [before, setBefore] = useState(false);
  const [sideBySide, setSideBySide] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [section, setSection] = useState<'phase' | 'finance' | 'report' | 'compare'>('phase');
  const [strategy, setStrategy] = useState<keyof typeof strategies>('balanced');
  const [shock, setShock] = useState(4);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('Ready');
  const [error, setError] = useState('');
  const [connection, setConnection] = useState<'checking' | 'online' | 'offline'>('checking');
  const [panel, setPanel] = useState<keyof typeof reviewSteps>('transit');
  const activeRequest = useRef<AbortController>();
  const inspector = useRef<HTMLElement>(null);
  const points = draft.edits[draft.index];
  const maxPeriod = (plan?.verification.periods.length ?? 1) - 1;
  const playbackEnd = plan?.verification.completion_period ?? 0;
  const cached = project?.id === cachedProjectId;
  const siteCandidates = (plan ? project?.review : review)?.sites ?? noCandidates;
  const currentStep = plan ? section === 'report' ? 6 : 7 : project?.prepared && panel === 'scenario' ? 5 :
    project?.assets ? panel === 'transit' ? 3 : panel === 'assumptions' ? 4 : 2 : project ? 1 : 0;
  const candidateCount = project?.prepared?.scenario.sites.filter(site => site.eligible).length ?? 0;
  const noEligibleBlocks = project?.prepared?.blocks.some(block => !block.options.length) ?? false;
  const projectList = useMemo(() => projects.slice().sort((a, b) => a.name.localeCompare(b.name)), [projects]);
  const showLibrary = !!project || projectList.length > 0;
  const offline = connection === 'offline';

  async function request<T>(endpoint: string, body?: unknown, signal?: AbortSignal) {
    try {
      const value = await requestProject<T>(endpoint, body, signal);
      setConnection('online');
      return value;
    } catch (problem) {
      if (problem instanceof PlanningConnectionError) setConnection('offline');
      throw problem;
    }
  }

  async function refreshProjects(signal: AbortSignal) {
    try {
      const list = await request<ProjectSummary[]>('/projects', undefined, signal);
      if (!Array.isArray(list)) throw new PlanningConnectionError();
      setProjects(list);
      return true;
    } catch {
      if (!signal.aborted) setConnection('offline');
      return false;
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void refreshProjects(controller.signal);
    return () => { controller.abort(); activeRequest.current?.abort(); };
  }, []);
  useEffect(() => {
    if (!playing || period >= playbackEnd) {
      if (playing) setPlaying(false);
      return;
    }
    const tick = window.setTimeout(() => { markPeriodRequested(); setPeriod(value => value + 1); }, 900 / speed);
    return () => window.clearTimeout(tick);
  }, [playing, period, speed, playbackEnd]);
  useEffect(() => { if (inspector.current) inspector.current.scrollTop = 0; }, [draw, panel, project?.id, !!plan]);

  function changePoints(update: (points: Point[]) => Point[]) {
    if (busy) return;
    setDraft(previous => ({ edits: [...previous.edits.slice(0, previous.index + 1), update(previous.edits[previous.index])],
      index: previous.index + 1 }));
  }

  function startDrawing(kind: 'boundary' | 'site', index?: number) {
    const shape = kind === 'boundary' ? boundary : index === undefined ? null : review?.sites[index]?.geometry;
    const ring = shape?.type === 'Polygon' && shape.coordinates.length === 1 ? shape.coordinates[0].slice(0, -1) as Point[] : [];
    setEditingSite(index ?? null);
    setDraw(kind); setDraft({ edits: [ring], index: 0 }); setError('');
  }

  function changeReview(next: Review, nextInspections = inspections) {
    setReview(next); setInspections(nextInspections);
    setReviewDirty(true); setConcept(false);
    if (project && !cached) saveReviewDraft(project, { review: next, inspections: nextInspections });
  }

  function scrub(next: number) {
    if (next !== period) markPeriodRequested();
    setPlaying(false); setBefore(false); setSideBySide(false); setPeriod(Math.min(maxPeriod, Math.max(0, next)));
  }

  async function guarded(task: (signal: AbortSignal) => Promise<void>) {
    if (busy) return;
    const controller = new AbortController();
    activeRequest.current?.abort();
    activeRequest.current = controller;
    setBusy(true); setError('');
    try {
      await task(controller.signal);
    } catch (reason) {
      if (!controller.signal.aborted) {
        setStatus('Review required');
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    } finally { if (!controller.signal.aborted) setBusy(false); }
  }

  async function runJob(endpoint: string, payload: unknown, signal: AbortSignal) {
    const job = await request<{ id: string }>(endpoint, payload, signal);
    const end = Date.now() + 245_000;
    while (!signal.aborted && Date.now() < end) {
      const state = await request<Job>('/jobs/' + job.id, undefined, signal);
      setStatus(state.stage);
      if (state.state === 'FAILED') throw new Error(state.error ?? 'Workflow job failed.');
      if (state.state === 'SUCCEEDED') return state.result;
      await new Promise(resolve => window.setTimeout(resolve, 500));
    }
    throw new Error(`The worker did not finish within the polling window. Job ${job.id}.`);
  }

  function reset() {
    setProject(null); setPlan(null); setPreviousPlan(null); setHistory([]); setReview(null);
    setBoundary(null); setFacts(null); setConfirmed(false); setName(''); setDraw(null);
    setDraft({ edits: [[]], index: 0 }); setInspections({}); setEditingSite(null); setConcept(false); setReviewDirty(false);
    setPlaying(false); setBefore(false); setSideBySide(false); setPeriod(0); setStatus('Ready'); setError('');
  }

  function applyProject(value: Project) {
    const restored = value.id === cachedProjectId ? null : readReviewDraft(value);
    setProject(value); setBoundary(value.boundary); setFacts(value.facts); setName(value.name);
    setReview(restored?.review ?? value.review ?? (value.assets ? blankReview(value) : null));
    setReviewDirty(!!restored);
    setInspections(restored?.inspections ?? {});
    setPanel(value.prepared && !restored ? 'scenario' : 'transit');
    setConcept(!!value.prepared && !restored);
    if (value.id !== cachedProjectId) setProjects(current => [...current.filter(item => item.id !== value.id), { id: value.id, name: value.name, version: value.version }]);
    return !!restored;
  }

  function applyPlan(next: Plan) {
    if (!next.verification.accepted) throw new Error('The candidate did not pass independent verification.');
    setConcept(false);
    setPlan(next); setPeriod(next.verification.completion_period); setBefore(false); setSideBySide(false);
    setPlaying(false); setSelected(''); setSection('phase'); setStatus('Independently verified');
  }

  async function loadHistory(identifier: string, signal: AbortSignal) {
    const list = await request<History>(`/projects/${identifier}/plans`, undefined, signal);
    setHistory(list);
    return list;
  }

  async function showPlan(identifier: string, signal: AbortSignal, current?: Project | null) {
    const next = await request<Plan>('/plans/' + identifier, undefined, signal);
    if (next.project_id !== current?.id || next.project_version !== current?.version) {
      applyProject(await request<Project>(`/projects/${next.project_id}?version=${next.project_version}`, undefined, signal));
    }
    setPreviousPlan(next.parent_id ? await request<Plan>('/plans/' + next.parent_id, undefined, signal) : null);
    applyPlan(next);
  }

  function openProject(identifier: string) {
    void guarded(async signal => {
      const value = await request<Project>(`/projects/${identifier}`, undefined, signal);
      setPlan(null); setPreviousPlan(null); setPlaying(false); setBefore(false); setSideBySide(false); setPeriod(0); setDraw(null); setSelected('');
      const restored = applyProject(value);
      const history = await loadHistory(identifier, signal);
      const latest = history.find(item => item.project_version === value.version);
      if (latest && !restored) await showPlan(latest.id, signal, value);
      else setStatus(restored ? 'Review draft restored' : value.assets ? 'Study model ready' : 'Project loaded');
    });
  }

  function selectPlan(identifier: string) {
    void guarded(signal => showPlan(identifier, signal, project));
  }

  function inspect(next: Boundary) {
    void guarded(async signal => {
      const result = await request<Facts>('/boundaries/inspect', { boundary: next }, signal);
      setFacts(result); setBoundary(next); setConfirmed(false); setDraw(null); setDraft({ edits: [[]], index: 0 });
      setStatus('Boundary ready for confirmation');
    });
  }

  function parseInput(text: string, site = false) {
    try {
      const shape = geometryFrom(text);
      if (site) appendSite(shape); else inspect(shape);
    } catch (problem) { setError(String(problem instanceof Error ? problem.message : problem)); }
  }

  function appendSite(shape: Boundary) {
    if (!project || !review || (editingSite === null && review.sites.length >= 4)) return;
    void guarded(async signal => {
      setStatus('Checking the transit site');
      const inspection = await request<SiteInspection>(`/projects/${project.id}/transit-sites/inspect`,
        { version: project.version, boundary: shape }, signal);
      const index = editingSite ?? review.sites.length;
      const previous = review.sites[index];
      const candidate: Candidate = { name: previous?.name ?? `Transit candidate ${index + 1}`,
        land_inr: previous?.land_inr ?? 0, disposition: previous?.disposition ?? 'retain', disposition_inr: previous?.disposition_inr ?? 0,
        geometry: inspection.geometry, availability_confirmed: false, no_existing_occupancy_confirmed: false,
        utilities_and_access_confirmed: false };
      const sites = [...review.sites];
      sites[index] = candidate;
      const checked = { ...inspections };
      if (previous) delete checked[siteKey(previous.geometry)];
      checked[siteKey(candidate.geometry)] = inspection;
      changeReview({ ...review, sites }, checked);
      setSelected(`T${String(index + 1).padStart(2, '0')}`);
      setPanel('transit'); setEditingSite(null); setDraw(null); setDraft({ edits: [[]], index: 0 });
      setStatus(inspection.issues.length ? 'Transit site needs review' : 'Transit site mapped');
    });
  }

  function useDraft() {
    try {
      const shape = draftPolygon(points);
      if (draw === 'site') appendSite(shape); else inspect(shape);
    } catch (problem) { setError(String(problem instanceof Error ? problem.message : problem)); }
  }

  async function analyze(value: Project, blocks: number, signal: AbortSignal) {
    setStatus('Submitting geographic analysis');
    await runJob(`/projects/${value.id}/analyze`, { version: value.version, target: blocks }, signal);
    const analyzed = await request<Project>(`/projects/${value.id}`, undefined, signal);
    applyProject(analyzed);
    setStatus('Study model ready');
    return analyzed;
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!boundary || !confirmed) return;
    void guarded(async signal => {
      const value = await request<Project>('/projects', { name, boundary, boundary_confirmed: true }, signal);
      applyProject({ ...value, facts: { ...value.facts, existing_preview: facts?.existing_preview } });
      await analyze(value, target, signal);
    });
  }

  function configure(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!project || !review || panel !== 'assumptions') return;
    void guarded(async signal => {
      await runJob(`/projects/${project.id}/configurations`, { version: project.version, review }, signal);
      saveReviewDraft(project, null);
      applyProject(await request<Project>(`/projects/${project.id}`, undefined, signal));
      setStatus('Concept ready for review');
    });
  }

  async function solve(value: Project, preset: keyof typeof strategies, signal: AbortSignal, parent?: Plan) {
    const path = parent ? `/plans/${parent.id}/replan` : `/projects/${value.id}/optimize`;
    const params = parent ? { effective_period: shock, increase_bps: 2500 } : { version: value.version, strategy: preset };
    const result = await runJob(path, params, signal);
    if (!result?.plan_id) throw new Error([result?.status, ...(result?.diagnostics ?? []), ...(result?.verification?.failures ?? [])]
      .filter(Boolean).join(' · ') || 'The worker did not publish a plan.');
    const next = await request<Plan>('/plans/' + result.plan_id, undefined, signal);
    setPreviousPlan(parent ?? null);
    applyPlan(next);
    await loadHistory(value.id, signal);
  }

  function runDemo() {
    void guarded(async signal => {
      const instance = await request<Project>('/projects', { name: demo.name, boundary: demo.boundary, boundary_confirmed: true }, signal);
      setPlan(null); setPreviousPlan(null); setDraw(null); setPlaying(false);
      applyProject(instance);
      const analyzed = await analyze(instance, demo.target, signal);
      await runJob(`/projects/${instance.id}/configurations`, { version: analyzed.version, review: demo.review }, signal);
      const configured = await request<Project>(`/projects/${instance.id}`, undefined, signal);
      applyProject(configured);
      await solve(configured, 'balanced', signal);
    });
  }

  function openCachedDemo() {
    void guarded(async signal => {
      const { kind, version, solver, schedule, verification, baseline, ...inputs } =
        await loadCachedDemo<Snapshot>(signal);
      if (kind !== 'cached_verified_demonstration' || version !== '2.0' || !verification?.accepted) {
        throw new Error('The cached demonstration snapshot could not be opened.');
      }
      applyProject({ ...inputs, id: cachedProjectId, version: 3 });
      applyPlan({ id: cachedProjectId, project_id: cachedProjectId, project_version: 3,
        strategy: 'balanced', solver, schedule, verification, baseline });
      setPreviousPlan(null); setHistory([]); setDraw(null); setStatus('Cached verified demonstration');
    });
  }

  const assetStats = project?.assets;
  return <div className="p2-app">
    <header className="p2-head">
      <div className="p2-brand"><span className="brand-mark" aria-hidden="true"><i/><i/><i/><i/></span><strong>PUNARNIRMAN</strong><span className="p2-version">2.0</span></div>
      <nav aria-label="Application views"><a href="/">Projects</a><a href="?legacy=1">Legacy Dharavi</a></nav>
      <div className="p2-status" role="status"><i data-state={busy ? 'busy' : offline && !cached ? 'offline' : connection} />
        {busy || cached ? status : offline ? 'Service offline' : connection === 'checking' ? 'Connecting…' : status}</div>
    </header>
    <div className="p2-stage"><div><h1>{project?.name ?? 'Create a redevelopment project'}</h1>
      <p>{cached ? 'Cached demonstration · archived solver result' : project ? `Project revision ${project.version}` :
        facts && draw !== 'boundary' ? 'Name the project and confirm the boundary to continue.' : 'Select a neighbourhood on the map to begin.'}</p></div>
      <div className="p2-actions">{project && <button type="button" disabled={busy} onClick={reset}>New project</button>}
        <button type="button" disabled={busy} onClick={openCachedDemo}>Open cached demo</button>
        <button type="button" disabled={busy} onClick={runDemo}>Run Dharavi demo</button></div>
    </div>
    <ol className="p2-steps" aria-label="Planning stages">{steps.map((step, i) => <li key={step} aria-current={currentStep === i ? 'step' : undefined}>
      <span>{i + 1}</span>{step}</li>)}</ol>
    {offline && !cached && <div className="p2-alert" role="status"><div><strong>Planning service offline.</strong> For the running local frontend, start the API and worker with <code>.\.venv\Scripts\python.exe scripts/dev.py --backend-only</code>.</div>
      <button type="button" disabled={busy} onClick={() => void guarded(async signal => {
        if (await refreshProjects(signal)) setStatus('Connected');
      })}>Check connection</button></div>}
    {error && !draw && <div className="p2-alert" role="alert"><span>{error}</span><button type="button" onClick={() => setError('')}>Dismiss</button></div>}
    <main className="p2-workbench" data-library={showLibrary}>
      {showLibrary && <aside className="p2-library" aria-label="Project library">
        <div className="p2-section"><h2>Projects</h2>
          <div className="p2-project-list">
            {projectList.length === 0 && <p>{offline ? 'Project library unavailable.' : 'No saved projects yet.'}</p>}
            {projectList.map(row => <button type="button" key={row.id} aria-pressed={row.id === project?.id} disabled={busy} onClick={() => openProject(row.id)}>
              <strong>{row.name}</strong><span>Revision {row.version}</span></button>)}
          </div>
        </div>
        {project && <section className="p2-section"><h2>Study area</h2>
          <dl className="p2-kv"><div><dt>Footprint</dt><dd>{number(project.facts.area_m2 / 10000)} ha</dd></div>
            <div><dt>Perimeter</dt><dd>{number(project.facts.perimeter_m)} m</dd></div>
            {assetStats && <><div><dt>Mapped footprints</dt><dd>{number(assetStats.layers.study_buildings.features.length)}</dd></div>
              <div><dt>Blocks</dt><dd>{assetStats.partition.actual}</dd></div></>}
          </dl>
          {assetStats?.blocks.features.map(row => <button type="button" className="p2-block-item" key={row.id}
            aria-pressed={String(row.id) === selected} onClick={() => setSelected(String(row.id))}>
            {row.id} <span>{number(row.properties.area_m2)} m²</span></button>)}
          {assetStats && <details><summary>Data and coverage</summary><p>{assetStats.partition.method}</p>
            {assetStats.provenance.records.map((record, index) => <p key={index}>{String(record.source ?? '')}</p>)}
            {assetStats.satellite ? <p>Sentinel-2 imagery available.</p> :
              !assetStats.provenance.warnings.some(warning => /satellite|sentinel/i.test(warning)) && <p>Satellite crop unavailable.</p>}
            {assetStats.provenance.warnings.map(warning => <p key={warning}>{warning}</p>)}</details>}
        </section>}
        {!!history.length && <section className="p2-section"><h2>Verified plans</h2>
          {history.map(item => <button className="p2-block-item" type="button" key={item.id} aria-pressed={plan?.id === item.id} disabled={busy}
            onClick={() => selectPlan(item.id)}>{item.parent_id ? 'Cost shock' : strategies[item.strategy as keyof typeof strategies]}
            <span>Revision {item.project_version}</span></button>)}
        </section>}
      </aside>}
      <div className="p2-map-panes" data-compare={sideBySide && !!plan}>
        {sideBySide && plan && <ProjectMap key="existing" comparisonLabel="Existing" project={project} boundary={boundary}
          draft={noPoints} candidates={siteCandidates} center={null} speed={1} drawing={null} plan={plan} period={0}
          before selected={selected} onPoint={() => {}} onMove={() => {}} onSelect={setSelected} />}
        <ProjectMap key="main" comparisonLabel={sideBySide && plan ? 'Proposed' : undefined}
          project={project} boundary={boundary} existingPreview={facts?.existing_preview} draft={points} candidates={siteCandidates} center={center} speed={speed}
          drawing={draw} plan={plan} period={sideBySide && plan ? plan.verification.completion_period : period}
          preview={concept && panel === 'scenario' && !draw}
          onPreview={reviewDirty ? undefined : show => { setConcept(show); if (show) setPanel('scenario'); }}
          before={!sideBySide && before} selected={selected} onPoint={point => changePoints(current => [...current, point])}
          onMove={(index, point) => changePoints(current => current.map((value, i) => i === index ? point : value))} onSelect={setSelected} />
      </div>
      <aside className="p2-inspector" aria-label="Planning controls" ref={inspector}>
        {draw && <section className="p2-section p2-edit"><h2>{draw === 'site' ? 'Transit site boundary' : 'Study boundary'}</h2>
          {draw === 'site' && <p>Draw outside the study polygon. Zoom in for a precise outline of at least 250 m².</p>}
          <p>{points.length} {points.length === 1 ? 'point' : 'points'}{points.length < 3 && ' · Add at least three points to outline the area.'}</p>
          {error && <p className="p2-field-error" role="alert">{error}</p>}
          <div className="p2-actions">
            <button type="button" disabled={busy || draft.index === 0} onClick={() => setDraft({ ...draft, index: draft.index - 1 })}>Undo</button>
            <button type="button" disabled={busy || draft.index === draft.edits.length - 1} onClick={() => setDraft({ ...draft, index: draft.index + 1 })}>Redo</button>
            <button type="button" disabled={busy || !points.length} onClick={() => changePoints(current => current.slice(0, -1))}>Remove last</button>
          </div>
          <div className="p2-actions"><button className="p2-primary" type="button" disabled={points.length < 3 || busy} onClick={useDraft}>
            {draw === 'site' ? 'Check and save site' : 'Use polygon'}</button>
            <button type="button" disabled={busy} onClick={() => { setDraw(null); setEditingSite(null); setDraft({ edits: [[]], index: 0 }); setError(''); }}>Cancel</button></div>
        </section>}
        {!project && draw !== 'boundary' && <>
          {!facts && <form className="p2-section" onSubmit={event => {
            event.preventDefault();
            void guarded(async signal => setLocations(await request('/locations?q=' + encodeURIComponent(search.trim()), undefined, signal)));
          }}>
            <h2>Locate the study area</h2>
            <label>City or locality<input value={search} minLength={3} onChange={event => setSearch(event.target.value)} placeholder="Search for a locality" /></label>
            <button type="submit" disabled={busy || search.trim().length < 3}>Search</button>
            {locations.map(location => <button className="p2-search-hit" type="button" key={location.label} onClick={() => {
              setCenter([location.longitude, location.latitude]); setLocations([]);
            }}>{location.label}</button>)}
          </form>}
          <section className="p2-section"><h2>{facts ? 'Selected boundary' : 'Boundary'}</h2>
            {facts && <dl className="p2-kv"><div><dt>Area</dt><dd>{number(facts.area_m2 / 10000)} ha</dd></div>
              <div><dt>Perimeter</dt><dd>{number(facts.perimeter_m)} m</dd></div><div><dt>Projected CRS</dt><dd>{facts.metric_crs}</dd></div></dl>}
            <div className="p2-actions p2-boundary-actions"><button type="button" disabled={busy} onClick={() => startDrawing('boundary')}>
              {facts ? boundary?.type === 'Polygon' && boundary.coordinates.length === 1 ? 'Edit boundary' : 'Redraw boundary' : 'Draw boundary'}</button>
              <label className="p2-file">Import GeoJSON<input type="file" aria-label="Import boundary GeoJSON" accept=".geojson,.json"
                onChange={event => { const file = event.target.files?.[0]; if (file && file.size <= 64_000) void file.text().then(text => parseInput(text));
                  else if (file) setError('Select a GeoJSON file under 64 KB.'); event.target.value = ''; }} /></label></div>
            <details><summary>Enter coordinates</summary>
              <label>Longitude, latitude per line<textarea rows={5} maxLength={12000} value={coordinates} onChange={event => setCoordinates(event.target.value)} /></label>
              <button type="button" disabled={busy || !coordinates.trim()} onClick={() => parseInput(coordinates)}>Check coordinates</button>
            </details>
          </section>
          {facts && <form className="p2-section" onSubmit={create}><h2>Project details</h2>
            <label>Project name<input minLength={2} required value={name} onChange={event => setName(event.target.value)} /></label>
            <label>Target redevelopment blocks<input type="number" min={2} max={12} value={target} onChange={event => setTarget(Number(event.target.value))} /></label>
            <label className="p2-check"><input type="checkbox" checked={confirmed} disabled={!facts} onChange={event => setConfirmed(event.target.checked)} />
              Confirm the boundary for scenario analysis</label>
            <button type="submit" className="p2-primary" disabled={busy || !confirmed}>Create and build study model</button>
          </form>}
        </>}
        {project && !project.assets && <section className="p2-section"><h2>Build the study model</h2>
          <p>{busy ? status : 'Load mapped buildings and roads, then generate blocks for this boundary.'}</p>
          <button type="button" className="p2-primary" disabled={busy} onClick={() => void guarded(signal => analyze(project, target, signal).then(() => undefined))}>Build study model</button>
        </section>}
        {project?.assets && review && !plan && draw !== 'site' && <>
          <div className="p2-subtabs p2-review-tabs">{(Object.keys(reviewSteps) as (keyof typeof reviewSteps)[]).map(step =>
            <button key={step} type="button" aria-pressed={panel === step} disabled={busy || (step === 'scenario' && (!project.prepared || reviewDirty))}
              onClick={() => setPanel(step)}>{reviewSteps[step]}</button>)}</div>
          {reviewDirty && !!project.prepared && <p className="p2-draft-note">Validate your saved draft to update the 3D concept.</p>}
          {panel !== 'scenario' && <ReviewPanel project={project} review={review} busy={busy} step={panel} selected={selected} inspections={inspections}
            onChange={changeReview} onDraw={index => startDrawing('site', index)} onImport={text => parseInput(text, true)} onSubmit={configure}
            onSelect={setSelected} onNext={() => setPanel(panel === 'transit' ? 'households' : 'assumptions')}
            onOpenStep={(step, id) => { setPanel(step); setSelected(id ?? ''); }} />}
          {panel === 'scenario' && project.prepared && <section className="p2-section"><h2>Validated configurations</h2>
            <p>{concept ? 'The map shows the concept buildings. Generate a plan to schedule construction and returns.' : 'Enable Proposed concept on the map to see the buildings.'}</p>
            <p>{project.prepared.baseline_households} households in the largest block · {total(project.prepared.compatible_baseline)} compatible transit units.</p>
            {project.prepared.blocks.map(block => <p key={block.id}>{block.id} · {block.geometry_eligibility ?? block.options.join(', ')}</p>)}
            {project.prepared.sites.map(site => <details className="p2-review-block" key={site.id}>
              <summary>{site.id} · {site.name}</summary>
              <button type="button" onClick={() => setSelected(site.id)}>Highlight site on map</button>
              <p>{number(site.area_m2)} m² · straight-line distances</p>
              {Object.entries(site.distance_m).map(([key, value]) => <p key={key}>{key} · {number(value)} m</p>)}
              {site.reasons.map(reason => <p className="p2-warning" key={reason}>{reason}</p>)}
              {project.prepared?.scenario.sites.find(row => row.id === site.id)?.configurations.map(option =>
                <p key={option.id}>{option.id} · {total(option.capacity)} units · {option.duration + option.readiness} periods to open · {rupees(option.construction_inr)}</p>)}
            </details>)}
            <label>Optimization strategy<select value={strategy} onChange={event => setStrategy(event.target.value as keyof typeof strategies)}>
              {Object.entries(strategies).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></label>
            <button className="p2-primary" type="button" disabled={busy || !candidateCount || noEligibleBlocks}
              onClick={() => void guarded(signal => solve(project, strategy, signal))}>Generate verified plan</button>
          </section>}
        </>}
        {project && plan && <>
          <div className="p2-subtabs">{(['phase', 'finance', 'compare', 'report'] as const).map(tab => <button type="button" key={tab}
            aria-pressed={section === tab} onClick={() => setSection(tab)}>{tab}</button>)}</div>
          <PlanPanel plan={plan} project={project} period={period} section={section} />
          {!cached && <section className="p2-section"><h2>Plan alternatives</h2>
            <label>Strategy<select value={strategy} onChange={event => setStrategy(event.target.value as keyof typeof strategies)}>
              {Object.entries(strategies).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></label>
            <button type="button" disabled={busy} onClick={() => void guarded(signal => solve(project, strategy, signal))}>Run strategy</button>
            <label>Cost shock period<input type="number" min={0} max={maxPeriod - 1} value={shock}
              onChange={event => setShock(Math.min(maxPeriod - 1, Math.max(0, Number(event.target.value))))} /></label>
            <button type="button" disabled={busy || !!plan.parent_id} onClick={() => void guarded(signal => solve(project, strategy, signal, plan))}>Replan with +25% construction cost</button>
            {previousPlan && <p>Original {rupees(previousPlan.verification.total_expenditure_inr)} · revised {rupees(plan.verification.total_expenditure_inr)}.</p>}
            <button type="button" disabled={busy} onClick={() => { setPlan(null); setPlaying(false); setBefore(false); setSideBySide(false); setPanel('transit'); }}>Review project assumptions</button>
          </section>}
        </>}
      </aside>
    </main>
    {plan && <section className="p2-timeline" aria-label="Housing and construction timeline">
      <div className="p2-timeline-head"><div><h2>Housing &amp; construction timeline</h2><p>{plan ? `Month ${period * (project?.prepared?.scenario.period_months ?? 6)} · Period ${period}` : 'Awaiting a verified plan'}</p></div>
        <div className="p2-actions">
          <button type="button" disabled={!plan} onClick={() => { setBefore(true); setSideBySide(false); setPlaying(false); }}>Existing</button>
          <button type="button" disabled={!plan} onClick={() => { setSideBySide(false); if (plan) scrub(plan.verification.completion_period); }}>Final</button>
          <button type="button" disabled={!plan} aria-pressed={sideBySide} onClick={() => {
            if (plan && !sideBySide) scrub(plan.verification.completion_period);
            setSideBySide(!sideBySide);
          }}>Side by side</button>
          <button type="button" disabled={!plan} onClick={() => scrub(0)}>Restart</button>
          <button type="button" disabled={!plan || period === 0} onClick={() => scrub(period - 1)}>Previous</button>
          <button className="p2-primary" type="button" disabled={!plan} onClick={() => {
            if (!playing && period >= plan.verification.completion_period) setPeriod(0);
            setBefore(false); setSideBySide(false); setPlaying(!playing);
          }}>{playing ? 'Pause' : 'Play'}</button>
          <button type="button" disabled={!plan || period === maxPeriod} onClick={() => scrub(period + 1)}>Next</button>
          <select aria-label="Playback speed" value={speed} onChange={event => setSpeed(Number(event.target.value))}>
            <option value="1">1×</option><option value="2">2×</option><option value="4">4×</option></select>
        </div>
      </div>
      {plan && <>
        <input aria-label="Planning period" type="range" min={0} max={maxPeriod} value={period} onChange={event => scrub(Number(event.target.value))} />
        <div className="p2-gantt">
          <div className="p2-gantt-row"><button type="button" onClick={() => setSelected(plan.schedule.facility.id)}>Transit</button>
            <div><span className="p2-transit-bar" style={{ left: `${plan.schedule.facility.start / maxPeriod * 100}%`,
              width: `${(plan.schedule.facility.operational - plan.schedule.facility.start) / maxPeriod * 100}%` }}>Ready {plan.schedule.facility.operational}</span></div></div>
          {plan.schedule.blocks.map(row => <div className="p2-gantt-row" key={row.id}><button type="button" aria-pressed={selected === row.id}
            onClick={() => setSelected(row.id)}>{row.id}</button><div>
              <span className={period >= row.returned ? 'p2-complete-bar' : 'p2-building-bar'}
                style={{ left: `${row.move_in / maxPeriod * 100}%`, width: `${(row.returned - row.move_in) / maxPeriod * 100}%` }}>
                {row.move_in}–{row.returned}</span></div></div>)}
        </div>
      </>}
    </section>}
  </div>;
}
