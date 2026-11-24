import { beforeEach, describe, expect, it, vi } from 'vitest';

// Each SQL call is captured; responses are queued per call in order.
const calls: { text: string; values: unknown[] }[] = [];
const responses: unknown[][] = [];
vi.mock('@/lib/db', () => ({
  getSql: () => (strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ text: strings.join('?'), values });
    return Promise.resolve(responses.shift() ?? []);
  },
}));
vi.mock('@/lib/signal-intelligence/generation', () => ({
  generateMarketSignals: vi.fn(async () => { throw new Error('An open, indexed market is required'); }),
}));

import { arcChain } from '@/lib/contracts';
import { generateScheduledSignals } from '@/lib/signal-intelligence/operations';

beforeEach(() => { calls.length = 0; responses.length = 0; });

describe('scheduled signal jobs are scoped to the active chain', () => {
  it('only claims jobs whose market is on the active chain', async () => {
    responses.push([]); // claim returns nothing
    await generateScheduledSignals({ maxMarkets: 1 });
    const claim = calls[0];
    expect(claim.text).toMatch(/markets_index/);
    expect(claim.text).toMatch(/chain_id = \?/);
    expect(claim.values).toContain(arcChain.id);
  });

  it('marks a failed job skipped when its market is not on the active chain, instead of leaving it running forever', async () => {
    responses.push([{ market_id: 'testnet-market', attempt_count: 1 }]); // claim
    responses.push([]); // chain-scoped retry/skip update matches no market row
    responses.push([{ status: 'skipped' }]); // fallback update
    const result = await generateScheduledSignals({ maxMarkets: 1 });
    const fallback = calls[2];
    expect(fallback, 'no fallback update was issued').toBeDefined();
    expect(fallback.text).toMatch(/status = 'skipped'/);
    expect(fallback.text).toMatch(/lease_token = null/);
    expect(result.skipped).toEqual(['testnet-market']);
  });
});
