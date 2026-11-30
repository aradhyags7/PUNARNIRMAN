import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadCachedDemo, PlanningConnectionError, requestProject } from '../redevelopment/api';

const checkBoundary = () => requestProject('/boundaries/inspect', { boundary: { type: 'Polygon' } });

afterEach(() => vi.unstubAllGlobals());

describe('redevelopment connections', () => {
  it.each([
    () => new Response(null, { status: 500 }),
    () => new Response('<!DOCTYPE html>', { status: 200 }),
    () => Response.json({ error: { code: 'PLANNING_API_UNAVAILABLE' } }, { status: 503 }),
  ])('handles empty or unavailable proxy responses', async reply => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply()));
    await expect(checkBoundary()).rejects.toBeInstanceOf(PlanningConnectionError);
  });

  it('preserves the API explanation for invalid geometry', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: { message: 'Close each ring.' } }, { status: 400 })));
    await expect(checkBoundary()).rejects.toThrow('Close each ring.');
  });

  it('loads archived playback from the static frontend route', async () => {
    const fetchDemo = vi.fn().mockResolvedValue(Response.json({ kind: 'cached_verified_demonstration' }));
    vi.stubGlobal('fetch', fetchDemo);
    await expect(loadCachedDemo(new AbortController().signal)).resolves.toMatchObject({ kind: 'cached_verified_demonstration' });
    expect(fetchDemo).toHaveBeenCalledWith('/demo/dharavi-verified.json', expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });
});
