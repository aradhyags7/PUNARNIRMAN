import { useEffect, useRef, type FormEvent } from 'react';
import { categories, total, type Candidate, type Project, type Review } from './contracts';
import { number, rupees } from '../workspace/model';
import type { SiteInspections } from './reviewDraft';
import { maxHouseholdsPerCategory, reviewRequirements, transitConfirmations } from './reviewRequirements';

const settings = [
  ['capital_inr', 'Opening capital (₹)', 1, 10 ** 13], ['crews', 'Construction crews', 1, 12],
  ['horizon', 'Planning periods', 2, 32], ['period_months', 'Months per period', 1, 12],
  ['construction_inr_per_m2', 'Permanent construction (₹/m² GFA)', 1, 200000],
  ['transit_inr_per_m2', 'Transit construction (₹/m² GFA)', 1, 200000],
  ['demolition_inr_per_m2', 'Demolition (₹/m² footprint)', 0, 20000],
  ['infrastructure_inr_per_m2', 'Infrastructure (₹/m² plot)', 0, 20000],
  ['overhead_bps', 'Overhead (basis points)', 0, 5000],
  ['relocation_inr_per_household', 'Relocation (₹/household per move)', 0, 10 ** 7],
  ['site_operating_inr_per_period', 'Transit operations (₹/period)', 0, 10 ** 9],
  ['permanent_unit_gross_m2', 'Permanent unit (gross m²)', 20, 140],
  ['transit_unit_gross_m2', 'Transit unit (gross m²)', 12, 80],
  ['assumed_fsi', 'Assumed FSI', .25, 10],
  ['max_permanent_floors', 'Maximum permanent floors', 1, 20],
  ['max_transit_floors', 'Maximum transit floors', 1, 12],
  ['site_build_periods', 'Transit construction periods', 1, 12],
  ['site_readiness_periods', 'Transit readiness delay', 0, 4],
  ['permanent_readiness_periods', 'Permanent readiness delay', 0, 4],
  ['move_in_periods', 'Move-in lead periods', 0, 3],
  ['return_periods', 'Return delay periods', 0, 3],
  ['contingency_percent', 'Transit contingency (%)', 0, 40],
  ['larger_transit_percent', 'Additional capacity option (%)', 0, 100],
] as const;

export function ReviewPanel({ project, review, busy, step, selected, inspections, onChange, onDraw, onImport, onSubmit, onSelect, onNext, onOpenStep }: {
  project: Project; review: Review; busy: boolean; step: 'transit' | 'households' | 'assumptions'; selected: string; inspections: SiteInspections;
  onChange: (review: Review) => void; onDraw: (index?: number) => void; onImport: (text: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void; onSelect: (id: string) => void; onNext: () => void;
  onOpenStep: (step: 'households' | 'transit', id?: string) => void;
}) {
  const updateSite = (index: number, next: Candidate) => onChange({ ...review, sites: review.sites.map((site, i) => i === index ? next : site) });
  const baseline = Math.max(0, ...Object.values(review.households).map(row => total(row.counts)));
  const compatible = categories.map(category => Math.max(0, ...Object.values(review.households).map(row => row.counts[category])));
  const features = project.assets?.blocks.features ?? [];
  const { blocks, candidates, pendingBlocks, readySites } = reviewRequirements(review, inspections, features.map(feature => String(feature.id)));
  const ratesReady = review.rate_source.trim().length >= 3 && review.rate_source.length <= 180;
  const siteToReview = candidates.find(candidate => candidate.mapIssues.length === 0) ?? candidates[0];
  const highlighted = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const row = highlighted.current;
    if (!row) return;
    const frame = requestAnimationFrame(() => row.scrollIntoView({ block: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  }, [step, selected]);
  return <form onSubmit={onSubmit} className="p2-panel-form">
    {step === 'households' && <section className="p2-section">
      <h2>Household review</h2>
      <p>Review all {features.length} blocks to plan the whole study area. Leave unused household categories at 0.</p>
      {blocks.map(({ id, issues }) => {
        const row = review.households[id];
        if (!row) return null;
        const update = (changes: Partial<typeof row>) => onChange({ ...review, households: { ...review.households, [id]: { ...row, ...changes } } });
        return <details key={id} ref={selected === id ? highlighted : undefined} open={selected === id ? true : undefined} className="p2-review-block">
          <summary>{id} <span>{total(row.counts)} households · {issues.length ? 'Needs review' : 'Ready'}</span></summary>
          {issues.length > 0 && <ul className="p2-review-issues">{issues.map(issue => <li key={issue}>{issue}</li>)}</ul>}
          <div className="p2-input-row">{categories.map(category => <label key={category}>{category}
            <input aria-label={`${id} ${category}`} type="number" min={0} max={maxHouseholdsPerCategory} step={1} required value={row.counts[category]}
              onChange={event => update({ counts: { ...row.counts, [category]: Number(event.target.value) } })} />
          </label>)}</div>
          <label>Demand source<select value={row.evidence} onChange={event => update({ evidence: event.target.value as typeof row.evidence })}>
            <option value="planner">Planner input</option><option value="survey_aggregate">Survey aggregates</option><option value="illustrative">Illustrative scenario</option>
          </select></label>
          <label>Source notes<input required minLength={3} maxLength={160} value={row.source} onChange={event => update({ source: event.target.value })} /></label>
          <label className="p2-check"><input type="checkbox" checked={row.eligible} onChange={event => update({ eligible: event.target.checked })} />
            Confirm household assumptions</label>
          <button type="button" onClick={() => onSelect(id)}>Highlight on map</button>
        </details>;
      })}
      <button type="button" className="p2-primary" onClick={onNext}>Continue to assumptions</button>
    </section>}
    {step === 'transit' && <section className="p2-section">
      <h2>Transit sites</h2>
      <p>One usable transit site is enough. Add up to four candidates if you want to compare options.</p>
      <p>Draw outside the study boundary and inside the mapped context. The app checks overlap, exclusions and road proximity.</p>
      <div className="p2-actions p2-site-actions">
        <button className="p2-primary" type="button" onClick={() => onDraw()} disabled={busy || review.sites.length >= 4}>Draw transit site</button>
        <label className="p2-file">Import site GeoJSON<input type="file" aria-label="Import site GeoJSON" accept=".geojson,.json" disabled={busy || review.sites.length >= 4}
          onChange={event => { const file = event.target.files?.[0]; if (file) void file.text().then(onImport); event.target.value = ''; }} /></label>
      </div>
      {!!baseline && <dl className="p2-kv">
        <div><dt>Largest block</dt><dd>{baseline} households</dd></div>
        <div><dt>Compatible baseline</dt><dd>{compatible.reduce((a, b) => a + b, 0)} units</dd></div>
      </dl>}
      {review.sites.map((site, index) => {
        const { id, inspection: checked, mapIssues, confirmations, ready } = candidates[index];
        return <details ref={selected === id ? highlighted : undefined} open={selected === id || undefined} className="p2-review-block" key={id}>
        <summary>{id} · {site.name} <span>{ready ? 'Ready for configuration' : mapIssues.length ? 'Map issue' : 'Confirmations needed'}</span></summary>
        {checked && <p>{number(checked.area_m2)} m²{checked.road_distance_m != null && ` · ${number(checked.road_distance_m)} m to a mapped road`}</p>}
        {mapIssues.map(issue => <p className="p2-warning" key={issue}>{issue}</p>)}
        {!mapIssues.length && confirmations.length > 0 && <p>Confirm {confirmations.join(', ')}.</p>}
        <label>Site name<input required value={site.name} onChange={event => updateSite(index, { ...site, name: event.target.value })} /></label>
        <label>Acquisition or lease (₹)<input type="number" required min={0} value={site.land_inr}
          onChange={event => updateSite(index, { ...site, land_inr: Number(event.target.value) })} /></label>
        {transitConfirmations.map(([key, label]) => <label className="p2-check" key={key}><input type="checkbox" checked={site[key]}
          onChange={event => updateSite(index, { ...site, [key]: event.target.checked })} />{label}</label>)}
        <label>After redevelopment<select value={site.disposition} onChange={event => updateSite(index, { ...site, disposition: event.target.value as Candidate['disposition'] })}>
          <option value="retain">Retain</option><option value="repurpose">Repurpose</option><option value="decommission">Decommission</option></select></label>
        <label>End-of-project expense (₹)<input type="number" required min={0} value={site.disposition_inr}
          onChange={event => updateSite(index, { ...site, disposition_inr: Number(event.target.value) })} /></label>
        <div className="p2-actions">
          <button type="button" onClick={() => onSelect(id)}>Show site</button>
          <button type="button" onClick={() => onDraw(index)}>Edit outline</button>
          <button type="button" onClick={() => onChange({ ...review, sites: review.sites.filter((_, i) => i !== index) })}>Remove candidate</button>
        </div>
        {project.prepared?.sites[index]?.reasons.map(reason => <p key={reason} className="p2-warning">{reason}</p>)}
      </details>})}
      <button type="button" className="p2-continue" onClick={onNext}>Continue to households</button>
    </section>}
    {step === 'assumptions' && <section className="p2-section">
      <h2>Planning assumptions</h2>
      <p>Enter rates and limits for this option. Concepts use 3.2 m floors, mapped exclusions and assumed plot ratios.</p>
      <label>Rate source<input required minLength={3} maxLength={180} value={review.rate_source}
        onChange={event => onChange({ ...review, rate_source: event.target.value })} /></label>
      <div className="p2-input-row">{settings.slice(0, 4).map(([key, label, min, max]) => <label key={key}>{label}
        <input type="number" min={min} max={max} value={review[key]} required onChange={event => onChange({ ...review, [key]: Number(event.target.value) })} />
      </label>)}</div>
      <details className="p2-review-block"><summary>Detailed rates, site and readiness assumptions</summary>
        <div className="p2-input-row">{settings.slice(4).map(([key, label, min, max]) => <label key={key}>{label}
          <input type="number" min={min} max={max} step={key === 'assumed_fsi' ? .05 : 1} value={review[key]} required
            onChange={event => onChange({ ...review, [key]: Number(event.target.value) })} />
        </label>)}</div>
      </details>
      <p>Opening capital {rupees(review.capital_inr)} · {review.horizon} periods</p>
      <div className="p2-review-checklist" aria-label="Configuration requirements">
        <h3>Before you configure</h3>
        <div><p><strong>Households</strong> · {blocks.length - pendingBlocks.length} of {blocks.length} blocks reviewed</p>
          {pendingBlocks.length > 0 && <button type="button" onClick={() => onOpenStep('households', pendingBlocks[0].id)}>
            Review {pendingBlocks[0].id}
          </button>}</div>
        <div><p><strong>Transit site</strong> · {readySites.length ? `${readySites[0].id} is ready. One site is enough.` :
          siteToReview ? `${siteToReview.id} ${siteToReview.mapIssues.length ? 'has a map issue.' : 'needs confirmations.'}` : 'Draw or import one candidate.'}</p>
          {!readySites.length && <button type="button" onClick={() => onOpenStep('transit', siteToReview?.id)}>
            {siteToReview ? `Review ${siteToReview.id}` : 'Open transit sites'}
          </button>}</div>
        {!ratesReady && <p>Add a rate source of at least 3 characters above.</p>}
      </div>
      <button className="p2-primary" type="submit" disabled={busy || pendingBlocks.length > 0 || !readySites.length || !ratesReady}>Validate and configure</button>
    </section>}
  </form>;
}
