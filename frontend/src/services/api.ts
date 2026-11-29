const ROOT = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');
export type Preset = 'balanced' | 'cost' | 'time';
export type JobStatus = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';
export interface ScenarioSummary { scenario_id: string; name: string; dataset_kind?: string; }
export interface ScenarioDefaults {
  scenario_id: string;
  initial_capital_inr: number;
  max_parallel_crews: number;
  starter_housing: { standard: number; accessible: number; livelihood: number };
  horizon_periods: number;
  period_months: number;
}
export interface BenchmarkRow {
  instance_id: string;
  algorithm: string;
  status: string;
  verification_status: string;
  makespan_periods: number | null;
  final_cash_balance_inr: number | null;
}
interface BenchmarkReport { results: BenchmarkRow[]; }
export interface Job { job_id: string; status: JobStatus; solver_status?: string | null; plan_id?: string | null; error?: string | null; }
export class ApiError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'ApiError';
  }
}
async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try { response = await fetch(ROOT + '/api/v1' + path, { ...init, headers: { Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...init?.headers } }); }
  catch { throw new ApiError('The planning API could not be reached.'); }
  const body: any = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(body?.error?.message ?? ('Request failed with HTTP ' + response.status), response.status);
  if (body === null) throw new ApiError('The planning API did not return JSON.');
  return body as T;
}
export const api = {
  health: () => call<{status?:string;schema_version?:string;queue_mode?:string}>('/health'),
  scenarios: () => call<ScenarioSummary[]>('/scenarios'),
  benchmarks: () => call<BenchmarkReport>('/benchmarks'),
  scenario: (id: string) => call<ScenarioDefaults>('/scenarios/' + encodeURIComponent(id)),
  optimize: (payload: unknown) => call<{job_id:string;status:JobStatus}>('/optimize', {method:'POST',body:JSON.stringify(payload)}),
  job: (id:string) => call<Job>('/jobs/' + encodeURIComponent(id)),
  plan: (id:string) => call<unknown>('/plans/' + encodeURIComponent(id)),
  verification: (id:string) => call<unknown>('/plans/' + encodeURIComponent(id) + '/verification'),
  replan: (id:string,payload:unknown) => call<{job_id:string;status:JobStatus}>('/plans/' + encodeURIComponent(id) + '/replan',{method:'POST',body:JSON.stringify(payload)})
};
