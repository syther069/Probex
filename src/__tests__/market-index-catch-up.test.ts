import { describe, expect, it, vi } from 'vitest';
import { catchUpIndex, type IndexReport, type IndexerTarget } from '@/lib/market-indexer';
import { indexTarget } from '@/lib/market-index-targets';

const target = {} as IndexerTarget;
/** Runs the catch-up over prepared answers; each step takes `stepMs` on a fake clock. */
function run(answers: IndexReport[], options: { budgetMs?: number; stepMs?: number } = {}) {
  let clock = 0;
  const step = vi.fn<(t: IndexerTarget, chunk: bigint) => Promise<{ body: IndexReport; status: number }>>(async () => {
    clock += options.stepMs ?? 1_000;
    return { body: answers.shift() ?? { indexed: false }, status: 200 };
  });
  const wait = vi.fn(async () => {});
  return { step, wait, result: catchUpIndex(target, { budgetMs: options.budgetMs ?? 60_000, step, now: () => clock, wait }) };
}
const part = (toBlock: number, finalizedBlock: number): IndexReport => ({ indexed: true, toBlock: String(toBlock), finalizedBlock: String(finalizedBlock), complete: toBlock === finalizedBlock });

describe('catching the site up with the chain', () => {
  it('goes on until the newest block', async () => {
    const { step, result } = run([part(100, 250), part(200, 260), part(260, 260)]);
    expect(await result).toEqual({ complete: true, blocksLeft: 0, error: null });
    expect(step).toHaveBeenCalledTimes(3);
  });
  it('is complete when there is nothing new', async () => {
    expect(await run([{ indexed: false }]).result).toEqual({ complete: true, blocksLeft: 0, error: null });
  });
  it('stops at its time budget and says how much is left, after at least one step', async () => {
    const { step, result } = run([part(100, 1_000), part(200, 1_000), part(300, 1_000)], { budgetMs: 1_500 });
    expect(await result).toEqual({ complete: false, blocksLeft: 800, error: null });
    expect(step).toHaveBeenCalledTimes(2);
    expect(await run([part(100, 1_000)], { budgetMs: 0 }).result).toMatchObject({ blocksLeft: 900 });
  });
  it('gets past a refusal of the RPC: it pauses and goes on in smaller steps', async () => {
    const { step, wait, result } = run([{ error: 'busy' }, part(100, 300), { error: 'busy' }, { error: 'busy' }, part(200, 300), part(300, 300)]);
    expect(await result).toEqual({ complete: true, blocksLeft: 0, error: null });
    const chunks = step.mock.calls.map((c) => c[1]);
    expect(chunks[1]).toBeLessThan(chunks[0]);
    expect(new Set(chunks.slice(1)).size).toBe(1);
    expect(wait).toHaveBeenCalledTimes(3);
  });
  it('gives up after three failures in a row, and says what is left', async () => {
    const { step, result } = run([part(100, 200), { error: 'down' }, { error: 'down' }, { error: 'down' }]);
    expect(await result).toEqual({ complete: false, blocksLeft: 100, error: 'down' });
    expect(step).toHaveBeenCalledTimes(4);
  });
  it('waits out the request limit of the RPC: same step size, and never counted as a failure', async () => {
    const limited = (): IndexReport => ({ error: 'refused', throttled: true });
    const { step, wait, result } = run([part(100, 200), limited(), limited(), limited(), limited(), part(200, 200)]);
    expect(await result).toEqual({ complete: true, blocksLeft: 0, error: null });
    expect(new Set(step.mock.calls.map((c) => c[1])).size).toBe(1);
    expect(wait).toHaveBeenCalledTimes(4);
  });
  it('says so when its time ran out while waiting for the request limit', async () => {
    const { result } = run([{ error: 'refused', throttled: true }], { budgetMs: 500 });
    expect(await result).toEqual({ complete: false, blocksLeft: null, error: null, throttled: true });
  });
  it('does not run beside another update', async () => {
    expect(await run([{ indexed: false, skipped: true, reason: 'lease is held' }]).result).toEqual({ complete: false, blocksLeft: null, error: expect.stringMatching(/already running/) });
  });
  it('goes on after a reorg reset, within its budget', async () => {
    const { step, result } = run([{ indexed: false, reorgReset: true }, part(50, 50)]);
    expect((await result).complete).toBe(true);
    expect(step).toHaveBeenCalledTimes(2);
  });
});

it('has no target while a network has no market contracts', () => {
  expect(indexTarget('mainnet')).toBeNull();
});
