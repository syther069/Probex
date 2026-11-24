import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: { text: string; values: unknown[] }[] = [];
let nextRows: Record<string, unknown>[] = [];
vi.mock('@/lib/db', () => ({
  getSql: () => (strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ text: strings.join('?').replace(/\s+/g, ' '), values });
    return Promise.resolve(nextRows);
  },
}));

import { arcChain } from '@/lib/contracts';
import {
  approvedToPublish, candidateFromMarket, decideCandidate, expireStale, queueCandidates, retryFailed, selectForQueue,
} from '@/lib/markets/promotion-queue';
import type { ArcSignalLiveMarket } from '@/lib/markets/liveMarketTypes';

const NOW = Date.parse('2026-11-24T12:00:00Z');
const DAY = 86_400_000;
const market = (over: Partial<ArcSignalLiveMarket> = {}): ArcSignalLiveMarket => ({
  id: 'kalshi:KX-1', source: 'kalshi', category: 'politics', title: 'Q', question: 'Will X happen?', outcomes: ['YES', 'NO'],
  marketProbability: 0.4, volume: 5000, liquidity: 2000, endDate: new Date(NOW + 30 * DAY).toISOString(),
  resolutionSource: 'Official source https://example.gov', sourceUrl: 'https://kalshi.com/markets/kx', externalMarketId: 'KX-1', ...over,
});

beforeEach(() => { calls.length = 0; nextRows = []; });

describe('candidateFromMarket / selectForQueue', () => {
  it('builds a row with the quality report, the other venues and the gap', () => {
    const c = candidateFromMarket(market({ oddsGapPoints: 14, otherVenues: [{ source: 'polymarket', price: 0.54, url: 'https://polymarket.com/event/x', liveMarketId: 'polymarket:9' }] }), NOW);
    expect(c.id).toBe(`${arcChain.id}:kalshi:KX-1`);
    expect(c.closeTime).toBe(new Date(NOW + 30 * DAY).toISOString());
    expect(c.quality.blocked).toBe(false);
    expect(c.oddsGapPoints).toBe(14);
    expect(c.otherVenues).toHaveLength(1);
  });

  it('queues only unblocked, unmirrored candidates, biggest odds gap first, then activity, up to the limit', () => {
    const picked = selectForQueue([
      market({ id: 'kalshi:quiet', volume: 10, liquidity: 0 }),
      market({ id: 'kalshi:gap', oddsGapPoints: 20 }),
      market({ id: 'kalshi:busy', volume: 90_000 }),
      market({ id: 'kalshi:noclose', endDate: undefined }),
      market({ id: 'kalshi:onarc', arcSettlement: { marketId: '0xabc', status: 'PROMOTED' } }),
      market({ id: 'internal:x', source: 'internal' }),
    ], NOW, 3);
    expect(picked.map((c) => c.liveMarketId)).toEqual(['kalshi:gap', 'kalshi:busy', 'kalshi:quiet']);
  });
});

describe('queue writes and transitions (guarded SQL)', () => {
  it('upserts per (chain, live market) and only refreshes rows still queued', async () => {
    await queueCandidates([market()], NOW);
    expect(calls).toHaveLength(1);
    expect(calls[0].text).toMatch(/insert into promotion_candidates/);
    expect(calls[0].text).toMatch(/on conflict \(chain_id, live_market_id\) do update/);
    expect(calls[0].text).toMatch(/where promotion_candidates.status = 'queued'/);
    expect(calls[0].values).toContain(arcChain.id);
  });

  it('approval is guarded: queued only, not blocked, still more than 24h from close; records the match confirmation', async () => {
    nextRows = [{ id: 'x' }];
    expect(await decideCandidate('x', 'approved', { confirmMatch: true })).toBe(true);
    expect(calls[0].text).toMatch(/set status = 'approved'/);
    expect(calls[0].text).toMatch(/status = 'queued'/);
    expect(calls[0].text).toMatch(/quality->>'blocked'/);
    expect(calls[0].text).toMatch(/close_time > now\(\) \+ interval '24 hours'/);
    expect(calls[0].values).toContain(true);
    nextRows = [];
    expect(await decideCandidate('x', 'rejected')).toBe(false);
  });

  it('expires queued and approved rows within 24h of close', async () => {
    await expireStale();
    expect(calls[0].text).toMatch(/set status = 'expired'/);
    expect(calls[0].text).toMatch(/status in \('queued', 'approved'\)/);
  });

  it('publishes only fresh approvals on the active chain, oldest first', async () => {
    await approvedToPublish(2);
    expect(calls[0].text).toMatch(/status = 'approved'/);
    expect(calls[0].text).toMatch(/decided_at > now\(\) - interval '6 hours'/);
    expect(calls[0].values).toEqual(expect.arrayContaining([arcChain.id, 2]));
  });

  it('retry moves only a failed row back to approved', async () => {
    nextRows = [{ id: 'x' }];
    expect(await retryFailed('x')).toBe(true);
    expect(calls[0].text).toMatch(/set status = 'approved'/);
    expect(calls[0].text).toMatch(/status = 'failed'/);
  });
});

import { planPublication } from '@/lib/markets/promotion-queue';

describe('planPublication: re-check approved candidates against the venue right before publishing', () => {
  const approved = (over: Record<string, unknown> = {}) => ({ ...candidateFromMarket(market(), NOW), status: 'approved' as const, ...over });

  it('publishes with the venue exact close time (seconds), never a fallback', () => {
    const plan = planPublication([approved()], [market()], NOW);
    expect(plan.failed).toEqual([]);
    expect(plan.ready).toHaveLength(1);
    expect(plan.ready[0].closeTimeSec).toBe(Math.floor((NOW + 30 * DAY) / 1000));
    expect(plan.ready[0].market.id).toBe('kalshi:KX-1');
  });

  it('fails a candidate the venue no longer lists', () => {
    const plan = planPublication([approved()], [], NOW);
    expect(plan.ready).toEqual([]);
    expect(plan.failed[0].reason).toMatch(/no longer listed/i);
  });

  it('fails a candidate whose quality is now blocked, naming the failing checks', () => {
    const plan = planPublication([approved()], [market({ endDate: new Date(NOW + 3_600_000).toISOString() })], NOW);
    expect(plan.ready).toEqual([]);
    expect(plan.failed[0].reason).toMatch(/close-time/);
  });

  it('never plans a candidate that is not approved', () => {
    const plan = planPublication([{ ...approved(), status: 'queued' as const }], [market()], NOW);
    expect(plan.ready).toEqual([]);
    expect(plan.failed[0].reason).toMatch(/not approved/i);
  });
});
