export const DHARAVI_SCENARIO = 'DHARAVI_SPATIAL_DEMO';

export type Housing = { standard: number; accessible: number; livelihood: number };
export type LandStatus = 'scenario_approved' | 'candidate' | 'restricted' | 'unknown';
export type Phase = 'existing' | 'active' | 'complete';

export interface Configuration {
  configuration_id: string;
  duration_periods: number;
  crew_requirement: number;
  rehab_capacity: Housing;
  total_cost_inr: number;
  sale_revenue_inr: number;
  livelihood_penalty: number;
}
export interface ScenarioData {
  scenario_id: string;
  name: string;
  dataset_kind: string;
  initial_capital_inr: number;
  max_parallel_crews: number;
  starter_housing: Housing;
  horizon_periods: number;
  period_months: number;
  finance_policy: { sale_revenue_lag_periods: number };
  blocks: {
    block_id: string; geometry_id: string | null; land_status: LandStatus;
    required_redevelopment: boolean; existing_households: Housing; configurations: Configuration[];
  }[];
  provenance: { id: string; category: string; source_name: string; method: string; limitations: string[] }[];
}

export interface Start {
  block_id: string;
  configuration_id: string;
  start_period: number;
  completion_period: number;
}
export interface Period {
  period: number;
  vacant_housing: Housing;
  housing_capacity: Housing | null;
  displaced_households: Housing | null;
  available_crews: number;
  cash_balance_inr: number;
  construction_expenditure_inr: number;
  capital_inflow_inr: number;
  sale_revenue_inr: number;
  pending_revenue_inr: number;
  blocks_completed: string[];
}
export interface Plan {
  plan_id: string;
  scenario_id: string;
  parent_plan_id: string | null;
  preset: string;
  solver_status: 'FEASIBLE' | 'OPTIMAL';
  solver_runtime_ms?: number | null;
  objective_value?: number | null;
  best_objective_bound?: number | null;
  objective_gap?: number | null;
  created_at?: string | null;
  dataset_kind: string | null;
  max_parallel_crews: number | null;
  horizon_periods: number | null;
  period_months?: number | null;
  schedule: Start[];
  period_states: Period[];
  metrics: {
    total_cost_inr: number;
    makespan_periods: number;
    realized_revenue_within_horizon_inr: number;
    pending_revenue_after_horizon_inr: number;
    final_cash_balance_inr: number;
    min_cash_balance_inr: number;
    total_modelled_households: number | null;
    households_accounted_for: number | null;
  };
  block_details?: Record<string, {
    geometry_id: string | null; existing_households: Housing; rehab_capacity: Housing;
    construction_expenditure_inr: number; crew_requirement: number; provenance_ref: string;
    height_m?: number | null; gross_floor_area_m2?: number | null;
  }>;
}
export interface Check {
  check_id: string;
  passed: boolean;
  applicability: 'applied' | 'not_applicable';
  message: string | null;
  explanation: string | null;
  block_ids: string[];
  periods: number[];
  expected: string | null;
  actual: string | null;
}
export interface Report {
  plan_id: string;
  scenario_id: string;
  verdict: 'ACCEPTED' | 'REJECTED';
  checks: Check[];
  financial_summary: { initial_capital_inr: number; cash_nonnegative_all_periods: boolean } | null;
}
export interface Diagnostics {
  summary?: string;
  additional_initial_capital_inr?: number | null;
  additional_starter_housing?: Housing | null;
  capital_status?: string;
  starter_housing_status?: string;
}

export interface VerifiedPlan { plan: Plan; report: Report }
export type Selection = { kind: 'block' | 'building' | 'proposed'; id: string; blockId?: string };

export function readVerifiedPlan(plan: unknown, report: unknown, planId: string, scenarioId: string): VerifiedPlan {
  const p = plan as Plan | null;
  const r = report as Report | null;
  if (
    !p || !r || p.plan_id !== planId || r.plan_id !== planId ||
    p.scenario_id !== scenarioId || r.scenario_id !== scenarioId ||
    (p.solver_status !== 'OPTIMAL' && p.solver_status !== 'FEASIBLE') ||
    r.verdict !== 'ACCEPTED' || !r.checks?.length || r.checks.some((check) => !check.passed) ||
    !Array.isArray(p.schedule) || !p.period_states?.length ||
    p.period_states.some((state, index) => state.period !== index) || !p.metrics
  ) {
    throw new Error('The job did not return a matching verified schedule and period states.');
  }
  return { plan: p, report: r };
}

export function phaseAt(item: Start, period: number): Phase {
  if (period >= item.completion_period) return 'complete';
  if (period >= item.start_period) return 'active';
  return 'existing';
}

export function totalHousing(housing: Housing | null | undefined): number | undefined {
  return housing ? housing.standard + housing.accessible + housing.livelihood : undefined;
}

const numberFormat = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
export function number(value: number | null | undefined): string {
  return value == null ? '—' : numberFormat.format(value);
}
export function rupees(value: number | null | undefined): string {
  if (value == null) return '—';
  const absolute = Math.abs(value);
  const sign = value < 0 ? '−' : '';
  if (absolute >= 10_000_000) return `${sign}₹${number(absolute / 10_000_000)} cr`;
  if (absolute >= 100_000) return `${sign}₹${number(absolute / 100_000)} lakh`;
  return `${sign}₹${number(absolute)}`;
}

export function blockName(id: string, orderedIds: string[]): string {
  const index = orderedIds.indexOf(id);
  return index < 0 ? id : `Block ${String(index + 1).padStart(2, '0')}`;
}
