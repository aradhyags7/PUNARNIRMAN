import type { ScenarioData } from '../workspace/model';
const ROOT = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');
export type Preset = 'balanced' | 'cost' | 'time';
export type JobStatus = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';
export interface ScenarioSummary { scenario_id: string; name: string; dataset_kind?: string; }
export interface BenchmarkRow {
  instance_id: string;
  algorithm: string;
  status: string;
  verification_status: string;
  makespan_periods: number | null;
  final_cash_balance_inr: number | null;
  total_cost_inr: number | null;
  min_cash_balance_inr: number | null;
  livelihood_penalty: number | null;
  housing_compatibility_passed?: boolean | null;
  crew_utilization_percent?: number | null;
  runtime_ms: number;
  failure_reason: string | null;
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
  const timeout = AbortSignal.timeout(20_000);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  try { response = await fetch(ROOT + '/api/v1' + path, { ...init, signal, headers: { Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...init?.headers } }); }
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
  scenario: (id: string) => call<ScenarioData>('/scenarios/' + encodeURIComponent(id)),
  optimize: (payload: unknown, signal?: AbortSignal) => call<{job_id:string;status:JobStatus}>('/optimize', {method:'POST',body:JSON.stringify(payload),signal}),
  job: (id:string, signal?: AbortSignal) => call<Job>('/jobs/' + encodeURIComponent(id), {signal}),
  jobResult: (id:string, signal?: AbortSignal) => call<unknown>('/jobs/' + encodeURIComponent(id) + '/result', {signal}),
  jobVerification: (id:string, signal?: AbortSignal) => call<unknown>('/jobs/' + encodeURIComponent(id) + '/verification', {signal}),
  plan: (id:string, signal?: AbortSignal) => call<unknown>('/plans/' + encodeURIComponent(id), {signal}),
  verification: (id:string, signal?: AbortSignal) => call<unknown>('/plans/' + encodeURIComponent(id) + '/verification', {signal}),
  replan: (id:string,payload:unknown, signal?: AbortSignal) => call<{job_id:string;status:JobStatus}>('/plans/' + encodeURIComponent(id) + '/replan',{method:'POST',body:JSON.stringify(payload),signal})
};
