import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { xaiPost, XaiBudgetError, type AttemptGate, type XaiUsageEvent } from '@/lib/xai';

// Audit 2: the request cap and the spending hold are taken before every HTTP attempt, retries and backup key included.
const ok = (json: unknown) => new Response(JSON.stringify(json), { status: 200, headers: { 'Content-Type': 'application/json' } });
const fail = (status: number) => new Response('busy', { status });
const answer = { id: 'resp_1', model: 'grok-4.7', usage: { cost_in_usd_ticks: 10_000_000 }, output: [] };
const keyOf = (init?: RequestInit) => String((init?.headers as Record<string, string>)?.Authorization ?? '');

beforeEach(() => {
  vi.stubEnv('XAI_API_KEY', 'main-key');
  vi.stubEnv('XAI_API_KEY_BACKUP', 'backup-key');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A gate with `slots` permits; every permit reports to its own list and is settled once. */
function gate(slots: number) {
  const permits: { id: number; keySlot: string; events: XaiUsageEvent[]; settled: number }[] = [];
  let denied = 0;
  const fn: AttemptGate = async ({ keySlot }) => {
    if (permits.length >= slots) { denied += 1; return { ok: false, reason: 'daily call cap reached' }; }
    const p = { id: permits.length + 1, keySlot, events: [] as XaiUsageEvent[], settled: 0 };
    permits.push(p);
    return { ok: true, onUsage: (e) => { p.events.push(e); }, settle: async () => { p.settled += 1; } };
  };
  return { fn, permits, denied: () => denied };
}

describe('beforeAttempt: a permit before every HTTP attempt', () => {
  it('a denied first attempt makes zero HTTP requests', async () => {
    const fetchMock = vi.fn(async () => ok(answer));
    vi.stubGlobal('fetch', fetchMock);
    const g = gate(0);
    await expect(xaiPost('/responses', {}, 3, { beforeAttempt: g.fn, useBackupKey: true })).rejects.toBeInstanceOf(XaiBudgetError);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(g.denied()).toBe(1);
  });

  it('one permit left and a retryable failure: no retry is sent, and the error says why', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => fail(503));
    vi.stubGlobal('fetch', fetchMock);
    const g = gate(1);
    const call = xaiPost('/responses', {}, 3, { beforeAttempt: g.fn }).catch((e) => e);
    await vi.runAllTimersAsync();
    const error = await call;
    expect(error).toBeInstanceOf(XaiBudgetError);
    expect(String(error.message)).toMatch(/daily call cap reached.*503/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(g.permits).toHaveLength(1);
    expect(g.permits[0].events.map((e) => e.status)).toEqual([503]);
    expect(g.permits[0].settled).toBe(1);
  });

  it('every retry and the backup-key attempt take their own permit, and report to it', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async (_u: string, init?: RequestInit) => (keyOf(init).includes('main') ? fail(402) : ok(answer)));
    vi.stubGlobal('fetch', fetchMock);
    const g = gate(5);
    const call = xaiPost('/responses', {}, 3, { beforeAttempt: g.fn, useBackupKey: true });
    await vi.runAllTimersAsync();
    await call;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(g.permits.map((p) => [p.keySlot, p.events.length, p.settled])).toEqual([['main', 1, 1], ['backup', 1, 1]]);
    expect(g.permits[1].events[0]).toMatchObject({ outcome: 'ok', responseId: 'resp_1' });
  });

  it('a timeout with unknown billing is reported to its own permit, then settled', async () => {
    const fetchMock = vi.fn(async () => { throw new Error('socket hang up'); });
    vi.stubGlobal('fetch', fetchMock);
    const g = gate(1);
    await expect(xaiPost('/responses', {}, 1, { beforeAttempt: g.fn })).rejects.toThrow(/socket hang up/);
    expect(g.permits[0].events).toEqual([expect.objectContaining({ outcome: 'network_error', usage: null })]);
    expect(g.permits[0].settled).toBe(1);
  });

  it('settles a hold only after its attempt record is written (a slow reporter included)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok(answer)));
    const order: string[] = [];
    const slowGate: AttemptGate = async () => ({
      ok: true,
      onUsage: async () => { await new Promise((r) => setTimeout(r, 5)); order.push('recorded'); },
      settle: async () => { order.push('settled'); },
    });
    await xaiPost('/responses', {}, 1, { beforeAttempt: slowGate });
    expect(order).toEqual(['recorded', 'settled']);
  });

  it('concurrent calls never take more permits than there are', async () => {
    const fetchMock = vi.fn(async () => ok(answer));
    vi.stubGlobal('fetch', fetchMock);
    const g = gate(2);
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => xaiPost('/responses', {}, 1, { beforeAttempt: g.fn })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('without a gate nothing changes: onUsage still sees every attempt', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok(answer)));
    const events: XaiUsageEvent[] = [];
    await xaiPost('/responses', {}, 1, { onUsage: (e) => { events.push(e); } });
    expect(events).toHaveLength(1);
  });
});

describe('the most HTTP attempts one call can make (independent audit, phase 12 budget simulation)', () => {
  it('two retryable failures then a key problem on the main key, then three on the backup key: 6 permits', async () => {
    vi.useFakeTimers();
    let n = 0;
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      n += 1;
      if (keyOf(init).includes('main-key')) return fail(n < 3 ? 503 : 402);
      return fail(503);
    });
    vi.stubGlobal('fetch', fetchMock);
    const g = gate(100);
    const call = xaiPost('/responses', {}, 3, { beforeAttempt: g.fn, useBackupKey: true });
    const settled = call.catch((e) => e);
    await vi.runAllTimersAsync();
    expect(await settled).toBeInstanceOf(Error);
    expect(g.permits.length).toBe(6);
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });
});
