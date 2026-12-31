import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { memoryActionStore } from './helpers/action-store';
import { actionsRefusal, queueMismatch } from '@/lib/admin/action-gate';
import { ActionRefused, type ActionHandler } from '@/lib/admin/action-types';
import { cancelAction, handlerFor, MAX_LATE_MS, runAction, runDueActions, scheduleAction, STALE_RUN_MINUTES } from '@/lib/admin/actions';
import { ACTION_HANDLERS } from '@/lib/admin/action-handlers';
import { closed } from './fixtures/closed';

// Mainnet plan PR 9: an action runs only after its wait, once, and never after a cancel; every step is audited.
const MINUTE = 60_000;
let clock: { now: number };
let mem: ReturnType<typeof memoryActionStore>;
let log: [string, string, string, unknown, string | null | undefined][];
let handler: Omit<ActionHandler, 'run'> & { run: Mock };
let failAudit: string | null;
let refresh: Mock;

const over = () => ({
  store: mem.store, handlers: { publish: handler as ActionHandler, 'market.settle': { ...handler, waits: false } as ActionHandler, quick: { ...handler, waits: false } as ActionHandler }, refusal: () => null, now: () => new Date(clock.now), refresh,
  audit: async (network: string, actor: string, action: string, detail: unknown, tx?: string | null) => {
    if (failAudit === action) throw new Error('audit down');
    log.push([network, actor, action, detail, tx]);
  },
});
const schedule = (network: 'testnet' | 'mainnet' = 'mainnet', kind = 'publish', payload: Record<string, unknown> = { id: 'a' }) => scheduleAction(network, kind, payload, 'pk1', over());

beforeEach(() => {
  clock = { now: Date.parse('2026-12-23T10:00:00Z') };
  mem = memoryActionStore(clock);
  log = [];
  failAudit = null;
  refresh = vi.fn(async () => 'The public pages show it within a minute.');
  handler = { waits: true, prepare: async () => ({ payload: {}, summary: [] }), target: (p) => `x:${String(p.id)}`, run: vi.fn(async () => ({ status: 'done', message: 'ok' })) };
});
afterEach(() => vi.unstubAllEnvs());

describe('the 10 minute wait', () => {
  it('runs a mainnet publish only once 10 minutes have passed', async () => {
    const { id, waitSeconds } = await schedule();
    expect(waitSeconds).toBe(600);
    clock.now += 10 * MINUTE - 1;
    expect(await runAction('mainnet', id, over())).toBeNull();
    expect((await runDueActions('mainnet', {}, over())).ran).toEqual([]);
    expect(handler.run).not.toHaveBeenCalled();
    clock.now += 1;
    expect((await runDueActions('mainnet', {}, over())).ran).toMatchObject([{ id, status: 'done' }]);
    expect(handler.run).toHaveBeenCalledTimes(1);
  });

  it('has no wait on testnet, or for an action that does not wait', async () => {
    expect((await schedule('testnet')).waitSeconds).toBe(0);
    expect((await schedule('mainnet', 'quick', { id: 'b' })).waitSeconds).toBe(0);
  });

  it('a cancel within the wait prevents the run, and is audited', async () => {
    const { id } = await schedule();
    expect(await cancelAction('mainnet', id, 'pk1', over())).toBe(true);
    clock.now += 60 * MINUTE;
    expect((await runDueActions('mainnet', {}, over())).ran).toEqual([]);
    expect(handler.run).not.toHaveBeenCalled();
    expect(log.map((l) => l[2])).toEqual(['action_confirmed', 'action_cancelled']);
  });

  it('a cancel after the start does nothing and says so', async () => {
    const { id } = await schedule('testnet');
    await runAction('testnet', id, over());
    expect(await cancelAction('testnet', id, 'pk1', over())).toBe(false);
  });

  it('a broken audit log cannot stop a cancel', async () => {
    const { id } = await schedule();
    failAudit = 'action_cancelled';
    await expect(cancelAction('mainnet', id, 'pk1', over())).rejects.toThrow('audit down');
    clock.now += 60 * MINUTE;
    expect(await runAction('mainnet', id, over())).toBeNull();
  });
});

describe('the site after an action', () => {
  const MARKET = `0x${'b1'.repeat(20)}`;
  const settle = async (payload: Record<string, unknown> = { id: 'a', market: MARKET }) => runAction('testnet', (await schedule('testnet', 'market.settle', payload)).id, over());
  const sends = (outcome: object) => handler.run.mockImplementation(async (_n: string, _p: unknown, sent: (h: string) => Promise<void>) => { await sent('0xhash'); return outcome; });
  it('brings the market up to date after its transaction, and says so', async () => {
    sends({ status: 'done', message: 'Confirmed on chain.' });
    expect(await settle()).toMatchObject({ status: 'done', message: 'Confirmed on chain. The public pages show it within a minute.' });
    expect(refresh).toHaveBeenCalledWith('testnet', MARKET, '0xhash');
  });
  it('does so after a step that stopped halfway, because its first transaction changed the market', async () => {
    sends({ status: 'failed', message: 'Step 1 of 2 only.' });
    expect(await settle()).toMatchObject({ status: 'failed' });
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it('never changes the result of the action, which is stored first', async () => {
    sends({ status: 'done', message: 'Confirmed on chain.' });
    refresh.mockImplementation(async () => { expect([...mem.rows.values()][0].status).toBe('done'); throw new Error('rpc down'); });
    expect(await settle()).toMatchObject({ status: 'done', message: expect.stringMatching(/^Confirmed on chain\. .*press Update site/) });
    expect(log.map((l) => l[2])).toEqual(['action_confirmed', 'action_done']);
  });
  it('reads nothing when no transaction was sent, or for an action that changes no market', async () => {
    handler.run.mockResolvedValue({ status: 'failed', message: 'refused' });
    await settle();
    sends({ status: 'done', message: 'ok' });
    await runAction('testnet', (await schedule('testnet', 'quick', { id: 'q', market: MARKET })).id, over());
    await settle({ id: 'c', market: null });
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('running once', () => {
  it('two runs at the same time execute the action once', async () => {
    const { id } = await schedule('testnet');
    const reports = await Promise.all([runAction('testnet', id, over()), runAction('testnet', id, over()), runDueActions('testnet', {}, over())]);
    expect(handler.run).toHaveBeenCalledTimes(1);
    expect(reports.slice(0, 2).filter(Boolean).length + (reports[2] as { ran: unknown[] }).ran.length).toBe(1);
  });

  it('refuses a second action for the same target while one waits or runs', async () => {
    const { id } = await schedule();
    await expect(schedule()).rejects.toThrow(/already waiting or running/);
    await cancelAction('mainnet', id, 'pk1', over());
    await expect(schedule()).resolves.toMatchObject({ waitSeconds: 600 });
  });

  it('keeps the hash, and calls an error after the send unknown, never failed', async () => {
    handler.run.mockImplementation(async (_n: string, _p: unknown, sent: (h: string) => Promise<void>) => { await sent('0xabc'); throw new Error('rpc gone'); });
    const { id } = await schedule('testnet');
    expect(await runAction('testnet', id, over())).toMatchObject({ status: 'unknown', txHash: '0xabc' });
    expect(mem.rows.get(id)).toMatchObject({ status: 'unknown', txHash: '0xabc' });
    expect(log.at(-1)).toMatchObject(['testnet', 'console-actions', 'action_unknown', { id }, '0xabc']);
  });

  it('a refusal at run time is a failure with its reason', async () => {
    handler.run.mockRejectedValue(new ActionRefused('The draft changed'));
    const { id } = await schedule('testnet');
    expect(await runAction('testnet', id, over())).toMatchObject({ status: 'failed', message: 'The draft changed', txHash: null });
  });

  it('a run that died becomes unknown and is never run again', async () => {
    const { id } = await schedule('testnet');
    await mem.store.claim(id);
    clock.now += STALE_RUN_MINUTES * MINUTE + 1;
    expect(await runDueActions('testnet', {}, over())).toEqual({ stale: 1, ran: [] });
    expect(mem.rows.get(id)!.status).toBe('unknown');
    expect(handler.run).not.toHaveBeenCalled();
    expect(log.at(-1)![2]).toBe('action_unknown');
  });

  it('a run that died stops blocking its market when the owner confirms again: no job is needed to clear it', async () => {
    const { id } = await schedule('testnet');
    await mem.store.claim(id);
    clock.now += STALE_RUN_MINUTES * MINUTE - 1;
    await expect(schedule('testnet')).rejects.toThrow(/already waiting or running/);
    clock.now += 2;
    const next = await schedule('testnet');
    expect(mem.rows.get(id)!.status).toBe('unknown');
    expect(mem.rows.get(next.id)!.status).toBe('scheduled');
    expect(log.map((l) => l[2])).toContain('action_unknown');
  });

  it('does not act on a confirmation more than 6 hours late', async () => {
    const { id } = await schedule();
    clock.now += 600_000 + MAX_LATE_MS + 1;
    expect(await runAction('mainnet', id, over())).toMatchObject({ status: 'failed', message: expect.stringMatching(/6 hours/) });
    expect(handler.run).not.toHaveBeenCalled();
  });

  it('stops starting new actions when its time is up', async () => {
    await schedule('testnet', 'publish', { id: 'a' });
    await schedule('testnet', 'publish', { id: 'b' });
    handler.run.mockImplementation(async () => { clock.now += 60_000; return { status: 'done', message: 'ok' }; });
    expect((await runDueActions('testnet', { budgetMs: 50_000 }, over())).ran).toHaveLength(1);
  });
});

describe('audit and refusals', () => {
  it('writes the confirmation, with who and what, before anything is queued', async () => {
    const { id } = await schedule();
    expect(log).toEqual([['mainnet', 'pk1', 'action_confirmed', { id, kind: 'publish', payload: { id: 'a' }, waitSeconds: 600 }, undefined]]);
  });

  it('queues nothing when the audit row cannot be written', async () => {
    failAudit = 'action_confirmed';
    await expect(schedule()).rejects.toThrow('audit down');
    expect(mem.rows.size).toBe(0);
  });

  it('keeps the result when only the result row cannot be written', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    failAudit = 'action_done';
    const { id } = await schedule('testnet');
    expect(await runAction('testnet', id, over())).toMatchObject({ status: 'done' });
    expect(mem.rows.get(id)!.status).toBe('done');
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('neither queues nor runs while the network refuses actions', async () => {
    const { id } = await schedule('testnet');
    const off = { ...over(), refusal: () => 'off' };
    await expect(scheduleAction('testnet', 'publish', { id: 'z' }, 'pk1', off)).rejects.toThrow('off');
    expect(await runAction('testnet', id, off)).toBeNull();
    expect(handler.run).not.toHaveBeenCalled();
  });

  it('refuses an unknown kind, including names every object has', () => {
    for (const kind of ['', 'nope', 'constructor', '__proto__', 'toString']) expect(() => handlerFor(kind)).toThrow('Unknown action');
  });

  it('waits for exactly the actions that publish or propose', () => {
    expect(Object.entries(ACTION_HANDLERS).filter(([, h]) => h.waits).map(([k]) => k).sort())
      .toEqual(['draft.approve', 'intent.approve', 'intent.publish', 'market.propose', 'market.result', 'promotion.approve', 'promotion.retry']);
  });
});

describe('which network may act', () => {
  const set = (values: Record<string, string>) => { for (const [k, v] of Object.entries({ DATABASE_URL: '', POSTGRES_URL: '', DATABASE_URL_TESTNET: '', DATABASE_URL_MAINNET: '', ...values })) vi.stubEnv(k, v); };
  it('testnet acts on a testnet build whose network database is the one the jobs use', () => {
    set({ NEXT_PUBLIC_ARC_NETWORK: 'testnet', DATABASE_URL: 'postgres://a/db' });
    expect(actionsRefusal('testnet')).toBeNull();
    set({ NEXT_PUBLIC_ARC_NETWORK: 'testnet', DATABASE_URL: 'postgres://a/db', DATABASE_URL_TESTNET: 'postgres://b/db' });
    expect(actionsRefusal('testnet')).toMatch(/not the one the market jobs use/);
  });
  it('the other network never acts: not on our site, which is a testnet build', () => {
    set({ NEXT_PUBLIC_ARC_NETWORK: 'testnet', DATABASE_URL: 'postgres://a/db', DATABASE_URL_MAINNET: 'postgres://a/db' });
    expect(queueMismatch('mainnet')).toMatch(/not available here/);
    // The exchange has actions of its own, and only with a database that is not the one of testnet.
    expect(actionsRefusal('mainnet')).toMatch(/DATABASE_URL_MAINNET/);
    set({ NEXT_PUBLIC_ARC_NETWORK: 'mainnet', DATABASE_URL: 'postgres://a/db', DATABASE_URL_MAINNET: 'postgres://a/db' });
    expect(queueMismatch('mainnet')).toBeNull();
    expect(actionsRefusal('mainnet')).toBeNull();
  });
  it('and a closed mainnet does not act anywhere', async () => {
    set({ NEXT_PUBLIC_ARC_NETWORK: 'mainnet', DATABASE_URL: 'postgres://a/db', DATABASE_URL_MAINNET: 'postgres://a/db' });
    vi.resetModules(); vi.doMock('@/lib/networks', closed);
    expect((await import('@/lib/admin/action-gate')).actionsRefusal('mainnet')).toMatch(/prelaunch/);
    vi.doUnmock('@/lib/networks'); vi.resetModules();
  });
});
