import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { grokSearch, xaiPost } from '@/lib/xai';

const ok = (json: unknown) => new Response(JSON.stringify(json), { status: 200, headers: { 'Content-Type': 'application/json' } });
const fail = (status: number) => new Response('busy', { status });

beforeEach(() => {
  vi.stubEnv('XAI_API_KEY', 'test-key');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('xaiPost budget and attempt counting (review fix 8)', () => {
  it('reports every attempt, retries included', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValueOnce(fail(503)).mockResolvedValueOnce(fail(429)).mockResolvedValueOnce(ok({ fine: true }));
    vi.stubGlobal('fetch', fetchMock);
    const onAttempt = vi.fn();
    const pending = xaiPost('/responses', {}, 3, { onAttempt });
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toEqual({ fine: true });
    expect(onAttempt).toHaveBeenCalledTimes(3);
  });

  it('passes the signal to fetch and makes no attempt once it is aborted', async () => {
    const fetchMock = vi.fn(async () => ok({}));
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    controller.abort(new Error('budget spent'));
    const onAttempt = vi.fn();
    await expect(xaiPost('/responses', {}, 3, { signal: controller.signal, onAttempt })).rejects.toThrow(/budget|abort/i);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onAttempt).not.toHaveBeenCalled();
  });

  it('stops retrying when the signal aborts during the backoff', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.signal).toBe(controller.signal);
      setTimeout(() => controller.abort(new Error('budget spent')), 10);
      return fail(503);
    });
    vi.stubGlobal('fetch', fetchMock);
    const started = Date.now();
    await expect(xaiPost('/responses', {}, 4, { signal: controller.signal })).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(Date.now() - started).toBeLessThan(900); // did not sit out the 1 s backoff
  });

  it('grokSearch forwards signal and onAttempt', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.signal).toBe(controller.signal);
      return ok({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'hello', annotations: [] }] }] });
    });
    vi.stubGlobal('fetch', fetchMock);
    const onAttempt = vi.fn();
    const r = await grokSearch({ prompt: 'p', signal: controller.signal, onAttempt });
    expect(r.text).toBe('hello');
    expect(onAttempt).toHaveBeenCalledTimes(1);
  });
});
