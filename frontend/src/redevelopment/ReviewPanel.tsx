import type { FormEvent } from 'react';
import { categories, total, type Candidate, type Project, type Review } from './contracts';
import { number, rupees } from '../workspace/model';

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

export function ReviewPanel({ project, review, busy, format, onChange, onDraw, onImport, onSubmit, onSelect }: {
  project: Project; review: Review; busy: boolean; format: string;
  onChange: (review: Review) => void; onDraw: () => void; onImport: (text: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void; onSelect: (id: string) => void;
}) {
  const updateSite = (index: number, next: Candidate) => onChange({ ...review, sites: review.sites.map((site, i) => i === index ? next : site) });
  const baseline = Math.max(0, ...Object.values(review.households).map(row => total(row.counts)));
  const compatible = categories.map(category => Math.max(0, ...Object.values(review.households).map(row => row.counts[category])));
  return <form onSubmit={onSubmit} className="p2-panel-form">
    <section className="p2-section">
      <h2>Household review</h2>
      <p>Enter aggregate households by compatibility category. Detected roofs provide geographic context.</p>
      {project.assets?.blocks.features.map(feature => {
        const id = String(feature.id);
        const row = review.households[id];
        if (!row) return null;
        const update = (changes: Partial<typeof row>) => onChange({ ...review, households: { ...review.households, [id]: { ...row, ...changes } } });
        return <details key={id} className="p2-review-block">
          <summary>{id} <span>{number(feature.properties.area_m2)} m² · {total(row.counts)} households</span></summary>
          <div className="p2-input-row">{categories.map(category => <label key={category}>{category}
            <input aria-label={`${id} ${category}`} type="number" min={0} max={3000} step={1} required value={row.counts[category]}
              onChange={event => update({ counts: { ...row.counts, [category]: Number(event.target.value) } })} />
          </label>)}</div>
          <label>Demand source<select value={row.evidence} onChange={event => update({ evidence: event.target.value as typeof row.evidence })}>
            <option value="planner">Planner input</option><option value="survey_aggregate">Survey aggregates</option><option value="illustrative">Illustrative scenario</option>
          </select></label>
          <label>Source notes<input required minLength={3} value={row.source} onChange={event => update({ source: event.target.value })} /></label>
          <label className="p2-check"><input type="checkbox" checked={row.eligible} onChange={event => update({ eligible: event.target.checked })} />
            Include as an approved scenario assumption</label>
          <button type="button" onClick={() => onSelect(id)}>Highlight on map</button>
        </details>;
      })}
    </section>
    <section className="p2-section">
      <h2>Reusable transit housing</h2>
      <dl className="p2-kv">
        <dt>Largest individual block</dt><dd>{baseline} households</dd>
        <dt>Category-compatible baseline</dt><dd>{compatible.reduce((a, b) => a + b, 0)} units</dd>
      </dl>
      {review.sites.map((site, index) => <details className="p2-review-block" key={index}>
        <summary>{site.name}</summary>
        <label>Site name<input required value={site.name} onChange={event => updateSite(index, { ...site, name: event.target.value })} /></label>
        <label>Acquisition or lease (₹)<input type="number" required min={0} value={site.land_inr}
          onChange={event => updateSite(index, { ...site, land_inr: Number(event.target.value) })} /></label>
        {([
          ['availability_confirmed', 'Available for use under scenario assumptions'],
          ['no_existing_occupancy_confirmed', 'Existing occupancy reviewed'],
          ['utilities_and_access_confirmed', 'Utilities and access reviewed'],
        ] as const).map(([key, label]) => <label className="p2-check" key={key}><input type="checkbox" checked={site[key]}
          onChange={event => updateSite(index, { ...site, [key]: event.target.checked })} />{label}</label>)}
        <label>After redevelopment<select value={site.disposition} onChange={event => updateSite(index, { ...site, disposition: event.target.value as Candidate['disposition'] })}>
          <option value="retain">Retain</option><option value="repurpose">Repurpose</option><option value="decommission">Decommission</option></select></label>
        <label>End-of-project expense (₹)<input type="number" required min={0} value={site.disposition_inr}
          onChange={event => updateSite(index, { ...site, disposition_inr: Number(event.target.value) })} /></label>
        <button type="button" onClick={() => onChange({ ...review, sites: review.sites.filter((_, i) => i !== index) })}>Remove candidate</button>
        {project.prepared?.sites[index]?.reasons.map(reason => <p key={reason} className="p2-warning">{reason}</p>)}
      </details>)}
      <div className="p2-actions">
        <button type="button" onClick={onDraw} disabled={review.sites.length >= 4}>Draw transit site</button>
        <label className="p2-file">Import site GeoJSON<input type="file" aria-label="Import site GeoJSON" accept=".geojson,.json" disabled={review.sites.length >= 4}
          onChange={event => { const file = event.target.files?.[0]; if (file) void file.text().then(onImport); event.target.value = ''; }} /></label>
      </div>
    </section>
    <section className="p2-section">
      <h2>Planning assumptions</h2>
      <p>Enter rates and limits for this option. Concepts use 3.2 m floors, mapped exclusions and assumed plot ratios.</p>
      <label>Rate source<input required minLength={3} value={review.rate_source}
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
      <p>Opening capital {rupees(review.capital_inr)} · {format}</p>
      <button className="p2-primary" type="submit" disabled={busy || !review.sites.length}>Validate and configure</button>
    </section>
  </form>;
}
