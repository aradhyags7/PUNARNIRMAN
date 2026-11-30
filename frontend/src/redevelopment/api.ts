const base = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '') + '/api/v2';

export class PlanningConnectionError extends Error {
  constructor() {
    super('The planning service could not be reached. Start the API and worker, then try again.');
  }
}

export async function requestProject<T>(endpoint: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const deadline = AbortSignal.timeout(18_000);
  let response: Response;
  try {
    response = await fetch(base + endpoint, {
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });
  } catch {
    if (signal?.aborted) throw signal.reason;
    throw new PlanningConnectionError();
  }
  const data = await response.json().catch(() => null);
  if (signal?.aborted) throw signal.reason;
  if (data === null || typeof data !== 'object') throw new PlanningConnectionError();
  if (!response.ok) {
    if (data.error?.code === 'PLANNING_API_UNAVAILABLE') throw new PlanningConnectionError();
    throw new Error(data.error?.message ?? `The planning request failed (HTTP ${response.status}).`);
  }
  return data as T;
}

export async function loadCachedDemo<T>(signal: AbortSignal): Promise<T> {
  const deadline = AbortSignal.timeout(18_000);
  const response = await fetch(`${import.meta.env.BASE_URL}demo/dharavi-verified.json`, {
    signal: AbortSignal.any([signal, deadline]),
  }).catch(() => undefined);
  const data = response?.ok ? await response.json().catch(() => null) : null;
  if (!data) throw new Error('The bundled Dharavi demonstration could not be loaded. Refresh the page and try again.');
  return data as T;
}
