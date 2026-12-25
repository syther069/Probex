import { describe, expect, it, vi } from 'vitest';
import { hexToString } from 'viem';
import type { XIntent } from '@/lib/x-intents-types';
import {
  buildIntentMarket, creationParams, intentFundingPlan, intentInitialLiquidity, INTENT_CATEGORY_IDS, intentCloseTime, publishNetworkGuard, publishUnit, PublishPendingError,
  priceTwinsToFail, planPublish, intentMarketId, selectPublishUnits, shouldStartUnit, checkLiquidityBounds, unitTimeNeededMs, termsMismatches, type IntentMarket, type OnChainTerms, type PublishTarget,
} from '@/lib/x-intents-publish';
import { keccak256 } from 'viem';
import { isMirroredAnalysis, isXIntentAnalysis, xIntentKind, decideXIntentProposal } from '@/lib/v2-settlement-keeper';
import { parseCryptoOracleSpec } from '@/lib/oracle-policy';

const NOW = new Date('2026-12-05T12:00:00Z');
const nowSec = Math.floor(NOW.getTime() / 1000);

// Same formulas as creationTarget() on V2.1 (src/lib/contracts-v2_1.ts v2_1Timing).
const target: PublishTarget = {
  generation: 'v2.1',
  timing: (closeTime, kind, options) => {
    const liveness = options?.liveness ?? (kind === 'event' ? 21_600n : 7_200n);
    const cutoff = kind === 'crypto' ? 900n : 3_600n;
    const window = kind === 'event' ? 604_800n : kind === 'crypto' ? 21_600n : 1_209_600n;
    return { liveness, voidAfter: closeTime + window + liveness + 172_800n + 7_200n, extraParams: { tradingCutoff: cutoff } };
  },
};

function intent(over: Partial<XIntent> = {}): XIntent {
  return {
    id: '11111111-2222-3333-4444-555555555555', chainId: 5042002, status: 'approved', group: 'world', kind: 'event',
    category: 'POLITICS', ladderId: null, ladderStep: null, topic: 'G20 communique',
    question: 'Will the G20 leaders\' communique published by Dec 16, 2026 contain the word "ceasefire"?',
    rule: 'YES if the official communique contains "ceasefire".', ifUnclear: 'NO', deadline: '2026-12-16', deadlineTime: null,
    sourceName: 'G20 host site', sourceUrl: 'https://g20.org', symbol: null, threshold: null, watchWord: null, heat: 62,
    heatFlags: [], peakHeat: 70, xLean: 0.4, xLeanState: 'available', counterCitations: [], evidence: null, activityState: null, lastObservedAt: null, lastVerifiedAt: null, lastVerifyFailedAt: null, heatHistory: [], approxPosts: 1200, venue: null, counterCase: 'Communiques avoid the word.',
    citations: [{ url: 'https://x.com/a/status/1', title: null, kind: 'x' }], model: 'grok-4.7',
    createdAt: '2026-12-05T08:00:00Z', decidedAt: '2026-12-05T09:00:00Z', publishedMarketId: null, error: null,
    ...over,
  };
}

const price = (over: Partial<XIntent> = {}) => intent({
  group: 'markets', kind: 'price', category: 'CRYPTO', question: 'Will BTC be at or above $50,000 at 00:00 UTC Dec 31, 2026?',
  deadline: '2026-12-31', deadlineTime: '2026-12-31T00:00:00Z', sourceName: 'CoinGecko', sourceUrl: 'https://www.coingecko.com',
  rule: 'YES if the CoinGecko BTC/USD price at 2026-12-31 00:00 UTC is at or above $50,000.',
  symbol: 'BTC', threshold: 50_000, ...over,
});

const build = (i: XIntent, opts: { disputeBond?: bigint } = {}) => {
  const r = buildIntentMarket(i, NOW, { target, disputeBond: opts.disputeBond ?? 25_000_000n, cryptoPolicyVersion: 1 });
  if (!r.ok) throw new Error(r.error);
  return r.market;
};

describe('publishing a lean that is not trustworthy (plan 1.3)', () => {
  const analysis = (i: XIntent) => JSON.parse(build(i).analysisJson).xIntent;

  it('publishes an unknown lean as null with its state, and no YES thesis', () => {
    const m = build(intent({ xLean: null, xLeanState: 'unknown' }));
    expect(JSON.parse(m.analysisJson).xIntent).toMatchObject({ xLean: null, xLeanState: 'unknown' });
    expect(m.thesisPredictsYes).toBe(false);
  });

  it('does not publish a thin-sample lean as a number, even a strong one', () => {
    const m = build(intent({ xLean: 0.8, xLeanState: 'insufficient' }));
    expect(analysis(intent({ xLean: 0.8, xLeanState: 'insufficient' }))).toMatchObject({ xLean: null, xLeanState: 'insufficient' });
    expect(m.thesisPredictsYes).toBe(false);
    expect(build(intent({ xLean: 0.8, xLeanState: 'available' })).thesisPredictsYes).toBe(true);
  });

  it('commits the same terms whatever the lean (the lean is not part of the terms)', () => {
    const base = build(intent({ xLean: 0.4, xLeanState: 'available' }));
    for (const over of [{ xLean: null, xLeanState: 'unknown' as const }, { xLean: 0.8, xLeanState: 'insufficient' as const }]) {
      const m = build(intent(over));
      expect([m.termsHash, m.marketId, m.ancillaryData]).toEqual([base.termsHash, base.marketId, base.ancillaryData]);
    }
  });
});

describe('intentCloseTime', () => {
  it('price intents close at deadlineTime; event and word_watch at 23:59:59 UTC on the deadline', () => {
    expect(intentCloseTime(price())).toBe(Date.parse('2026-12-31T00:00:00Z') / 1000);
    expect(intentCloseTime(intent())).toBe(Date.parse('2026-12-16T23:59:59Z') / 1000);
    expect(intentCloseTime(intent({ kind: 'word_watch', deadlineTime: '2026-12-10T10:00:00Z' }))).toBe(Date.parse('2026-12-16T23:59:59Z') / 1000);
    expect(intentCloseTime(price({ deadlineTime: null }))).toBeNull();
    expect(intentCloseTime(intent({ deadline: 'soon' }))).toBeNull();
  });
});

describe('scheduled release close', () => {
  const fomc = (over: Partial<XIntent> = {}) => intent({
    deadline: '2026-12-16', deadlineTime: '2026-12-16T19:00:00Z',
    question: 'Will the December 16, 2026 FOMC statement set the target range at 4.00 to 4.25%?', ...over,
  });

  it('an event with a deadlineTime on its deadline date closes at that time, so the trading cutoff falls before the release', () => {
    const release = Date.parse('2026-12-16T19:00:00Z') / 1000;
    expect(intentCloseTime(fomc())).toBe(release);
    const m = build(fomc());
    expect(m.closeTime).toBe(BigInt(release));
    expect(m.closeTime - m.tradingCutoff).toBe(BigInt(release - 3_600));
  });

  it('an event with a deadlineTime on another date, or none, still closes at 23:59:59 UTC on the deadline', () => {
    const eod = Date.parse('2026-12-16T23:59:59Z') / 1000;
    expect(intentCloseTime(fomc({ deadlineTime: null }))).toBe(eod);
    expect(intentCloseTime(fomc({ deadlineTime: '2026-12-17T01:00:00Z' }))).toBe(eod);
  });

  it('the criteria say trading ends before the event or release and the operator reads the result afterwards', () => {
    expect(build(fomc()).resolutionCriteria).toMatch(/Trading closes before the scheduled event or release\. The result is read from the source afterwards\./);
    expect(build(intent()).resolutionCriteria).not.toMatch(/scheduled event or release/i);
  });
});

describe('buildIntentMarket', () => {
  it('says whether the idea came from X or from an official calendar', () => {
    const origin = (i: XIntent) => JSON.parse(build(i).analysisJson).xIntent.origin;
    expect(origin(intent())).toBe('x');
    expect(origin(intent({ model: 'calendar' }))).toBe('calendar');
  });

  it('event intents: policy 2 version 2, event timing (60 min cutoff, 6 h liveness, 7-day window), 50 USDC bond minimum', () => {
    const m = build(intent());
    const close = BigInt(Date.parse('2026-12-16T23:59:59Z') / 1000);
    expect(m.closeTime).toBe(close);
    expect(m.oraclePolicyId).toBe(2);
    expect(m.oraclePolicyVersion).toBe(2);
    expect(m.liveness).toBe(21_600n);
    expect(m.tradingCutoff).toBe(3_600n);
    expect(m.voidAfter).toBe(close + 604_800n + 21_600n + 172_800n + 7_200n);
    expect(m.proposerBond).toBe(50_000_000n);
    expect(build(intent(), { disputeBond: 80_000_000n }).proposerBond).toBe(80_000_000n);
    expect(build(intent({ kind: 'word_watch', watchWord: 'ceasefire' })).oraclePolicyId).toBe(2);
  });

  it('price intents: policy 1, crypto timing, the configured dispute bond', () => {
    const m = build(price());
    expect(m.closeTime).toBe(BigInt(Date.parse('2026-12-31T00:00:00Z') / 1000));
    expect(m.oraclePolicyId).toBe(1);
    expect(m.liveness).toBe(7_200n);
    expect(m.tradingCutoff).toBe(900n);
    expect(m.proposerBond).toBe(25_000_000n);
  });

  it('maps categories to the registry ids', () => {
    expect(INTENT_CATEGORY_IDS).toEqual({ CRYPTO: 1, SPORTS: 2, POLITICS: 3, TECHNOLOGY: 4, ECONOMICS: 5, CULTURE: 6 });
    expect(build(intent({ category: 'POLITICS' })).categoryId).toBe(3);
    expect(build(intent({ category: 'CULTURE' })).categoryId).toBe(6);
    expect(build(price()).categoryId).toBe(1);
  });

  it('gives a deterministic, recognisable market id', () => {
    const a = build(intent());
    expect(a.legacyMarketId).toBe('XINTENT-11111111-2222-3333-4444-555555555555');
    expect(a.marketId).toMatch(/^0x[0-9a-f]{64}$/);
    expect(build(intent()).marketId).toBe(a.marketId);
    expect(build(intent({ id: 'other' })).marketId).not.toBe(a.marketId);
    expect(a.metadataURI).toBe('arcsignal://v2/markets/XINTENT-11111111-2222-3333-4444-555555555555');
  });

  it('writes the analysis_json contract: an X Intent, never mirrored, the event kind goes to manual review', () => {
    const m = build(intent({ ladderId: 'L1', ladderStep: 2, venue: { venue: 'kalshi', url: 'https://kalshi.com/x', title: 't', yesPrice: 0.3 } }));
    expect(m.analysisJson).toBe(JSON.stringify(m.analysis));
    expect(isXIntentAnalysis(m.analysisJson)).toBe(true);
    expect(isMirroredAnalysis(m.analysisJson)).toBe(false);
    expect(xIntentKind(m.analysisJson)).toBe('event');
    expect(decideXIntentProposal(m.analysisJson)).toEqual({ action: 'manual-review', reason: 'X Intent event: the operator proposes from G20 host site' });
    const a = JSON.parse(m.analysisJson);
    expect(a.source).toBe('x-intent');
    expect(a.oracle).toBeUndefined();
    expect(a.xIntent).toEqual({
      id: '11111111-2222-3333-4444-555555555555', origin: 'x', kind: 'event', rule: 'YES if the official communique contains "ceasefire".',
      ifUnclear: 'NO', sourceName: 'G20 host site', sourceUrl: 'https://g20.org', watchWord: null, xLean: 0.4, xLeanState: 'available',
      counterCase: 'Communiques avoid the word.', venue: { venue: 'kalshi', url: 'https://kalshi.com/x', title: 't', yesPrice: 0.3 },
      ladderId: 'L1', ladderStep: 2, heatAtPublish: 62, group: 'world',
      citations: [{ url: 'https://x.com/a/status/1', title: null, kind: 'x' }],
    });
  });

  it('price intents carry the crypto oracle spec, which the settlement parser accepts', () => {
    const m = build(price());
    expect(xIntentKind(m.analysisJson)).toBe('price');
    expect(decideXIntentProposal(m.analysisJson)).toBeNull();
    const spec = parseCryptoOracleSpec(m.analysisJson, Number(m.closeTime));
    expect(spec).toMatchObject({ provider: 'coingecko', symbol: 'BTC', targetPrice: 50_000, comparator: 'gte', resolutionTimestamp: Number(m.closeTime) });
  });

  it('commits the terms: termsHash and ancillary data change with the rule and carry the market id', () => {
    const a = build(intent());
    expect(build(intent({ rule: 'a different rule' })).termsHash).not.toBe(a.termsHash);
    const ancillary = JSON.parse(hexToString(a.ancillaryData));
    expect(ancillary.marketId).toBe(a.marketId);
    expect(ancillary.question).toBe(intent().question);
    expect(ancillary.resolutionCriteria).toContain('https://g20.org');
    expect(ancillary.resolutionCriteria).toContain('If unclear: NO');
  });

  it('refuses (never throws) a close under 24 hours away, which also covers the 1 h plus cutoff lead time', () => {
    const soonEvent = intent({ deadline: '2026-12-05' }); // closes 23:59:59 today, ~12 h ahead
    expect(buildIntentMarket(soonEvent, NOW, { target })).toEqual({ ok: false, error: expect.stringContaining('outside the outcome window') });
    // A price draft whose title and rule state its own observation time, so only the window decides.
    const at = (sec: number) => {
      const iso = new Date(sec * 1000).toISOString();
      const words = `${iso.slice(11, 19)} UTC on ${iso.slice(0, 10)}`;
      return price({
        deadline: iso.slice(0, 10), deadlineTime: iso, question: `Will BTC be at or above $50,000 at ${words}?`,
        rule: `YES if the CoinGecko BTC/USD price at ${words} is at or above $50,000.`,
      });
    };
    expect(buildIntentMarket(at(nowSec + 86_400 - 1), NOW, { target })).toEqual({ ok: false, error: expect.stringContaining('outside the outcome window') });
    expect(buildIntentMarket(at(nowSec + 86_400), NOW, { target }).ok).toBe(true);
  });

  it('refuses without a V2.1 target, a price intent the oracle cannot settle, or a bad deadline', () => {
    expect(buildIntentMarket(intent(), NOW, { target: null })).toEqual({ ok: false, error: expect.stringContaining('V2.1') });
    expect(buildIntentMarket(intent(), NOW, { target: { ...target, generation: 'v2' } }).ok).toBe(false);
    expect(buildIntentMarket(price({ symbol: 'NOTACOIN' }), NOW, { target }).ok).toBe(false);
    // The oracle settles YES at or above the threshold; inverted or mismatched wording must never publish.
    expect(buildIntentMarket(price({ question: 'Will BTC fall below $50,000 by 00:00 UTC Dec 31, 2026?' }), NOW, { target }))
      .toEqual({ ok: false, error: expect.stringContaining('does not match the at-or-above threshold') });
    expect(buildIntentMarket(price({ rule: 'YES if the price is at or above $55,000.' }), NOW, { target }).ok).toBe(false);
    expect(buildIntentMarket(price({ threshold: null }), NOW, { target }).ok).toBe(false);
    // An approved draft that names another price venue never publishes: the terms would promise a source nobody reads.
    expect(buildIntentMarket(price({ sourceName: 'Coinbase Bitcoin price page' }), NOW, { target }))
      .toEqual({ ok: false, error: expect.stringMatching(/Coinbase.*CoinGecko/) });
    expect(buildIntentMarket(price({ deadlineTime: null }), NOW, { target }).ok).toBe(false);
    expect(buildIntentMarket(intent({ deadline: 'not a date' }), NOW, { target }).ok).toBe(false);
  });
});

describe('publishNetworkGuard', () => {
  const ok = { networkId: 'testnet' as const, chainId: 5042002, rpcChainId: 5042002, allowNetworks: undefined };
  it('allows testnet by default', () => {
    expect(publishNetworkGuard(ok)).toEqual({ ok: true });
    expect(publishNetworkGuard({ ...ok, allowNetworks: 'testnet, mainnet' })).toEqual({ ok: true });
  });

  it('refuses mainnet even when the env allows it', () => {
    expect(publishNetworkGuard({ networkId: 'mainnet', chainId: 5042, rpcChainId: 5042, allowNetworks: 'mainnet' }).ok).toBe(false);
    expect(publishNetworkGuard({ networkId: 'mainnet', chainId: 5042, rpcChainId: 5042, allowNetworks: 'testnet,mainnet' }).ok).toBe(false);
  });

  it('refuses when testnet is not allowed, or the chain or RPC is not Arc testnet', () => {
    expect(publishNetworkGuard({ ...ok, allowNetworks: 'mainnet' }).ok).toBe(false);
    expect(publishNetworkGuard({ ...ok, allowNetworks: 'none' }).ok).toBe(false);
    expect(publishNetworkGuard({ ...ok, chainId: 5042 }).ok).toBe(false);
    expect(publishNetworkGuard({ ...ok, rpcChainId: 5042 }).ok).toBe(false);
    expect(publishNetworkGuard({ ...ok, rpcChainId: null }).ok).toBe(false);
  });
});

describe('selectPublishUnits', () => {
  const single = (id: string) => intent({ id });
  const step = (id: string, ladderId: string, ladderStep: number) => intent({ id, ladderId, ladderStep });

  it('groups ladders as one unit in step order and caps the run at 3 intents', () => {
    const units = selectPublishUnits([single('a'), step('l2', 'L', 2), step('l1', 'L', 1), single('b'), single('c')], { perRun: 3, pageFull: false });
    expect(units.map((u) => u.intents.map((i) => i.id))).toEqual([['a'], ['l1', 'l2']]);
  });

  it('never splits a ladder: one that does not fit waits for the next run', () => {
    const units = selectPublishUnits([single('a'), single('b'), step('l1', 'L', 1), step('l2', 'L', 2), single('c')], { perRun: 3, pageFull: false });
    expect(units.map((u) => u.intents.map((i) => i.id))).toEqual([['a'], ['b']]);
  });

  it('drops a trailing ladder when the page was full (its other steps may be on the next page)', () => {
    const units = selectPublishUnits([single('a'), step('l1', 'L', 1)], { perRun: 3, pageFull: true });
    expect(units.map((u) => u.intents.map((i) => i.id))).toEqual([['a']]);
  });
});

describe('publishUnit: ladders all or nothing', () => {
  const ladder = [intent({ id: 's1', ladderId: 'L', ladderStep: 1 }), intent({ id: 's2', ladderId: 'L', ladderStep: 2 }), intent({ id: 's3', ladderId: 'L', ladderStep: 3 })];
  const deps = () => ({
    build: (i: XIntent, at: Date | null) => buildIntentMarket(i, at ?? NOW, { target, disputeBond: 25_000_000n, cryptoPolicyVersion: 1, reconcile: at === null }),
    now: () => NOW,
    createMarkets: vi.fn(async (markets: IntentMarket[]) => ({
      hash: '0xabc' as const, blockNumber: 10n,
      addresses: new Map(markets.map((m, n) => [m.marketId.toLowerCase(), `0x${String(n + 1).repeat(40)}` as `0x${string}`])),
    })),
    indexMarket: vi.fn<(market: IntentMarket) => Promise<void>>(async () => undefined),
    markPublished: vi.fn<(entries: { intentId: string; marketId: string }[]) => Promise<number>>(async (e) => e.length),
    markFailed: vi.fn<(ids: string[], error: string) => Promise<number>>(async (ids) => ids.length),
    // Factory marketById: nothing on chain yet by default.
    lookupMarkets: vi.fn(async (ids: `0x${string}`[]) => new Map<string, `0x${string}` | null>(ids.map((id) => [id.toLowerCase(), null]))),
  });

  it('creates every step in one batch and marks each published', async () => {
    const d = deps();
    const r = await publishUnit({ ladderId: 'L', intents: ladder }, d);
    expect(r.status).toBe('published');
    expect(d.createMarkets).toHaveBeenCalledTimes(1);
    expect(d.createMarkets.mock.calls[0][0]).toHaveLength(3);
    expect(d.indexMarket).toHaveBeenCalledTimes(3);
    expect(d.markPublished.mock.calls.flatMap((c) => c[0].map((e) => e.intentId))).toEqual(['s1', 's2', 's3']);
    expect(d.markFailed).not.toHaveBeenCalled();
  });

  it('one step that cannot be built: nothing is created and every step is marked failed', async () => {
    const d = deps();
    const bad = [...ladder.slice(0, 2), intent({ id: 's3', ladderId: 'L', ladderStep: 3, deadline: 'bad' })];
    const r = await publishUnit({ ladderId: 'L', intents: bad }, d);
    expect(r.status).toBe('failed');
    expect(d.createMarkets).not.toHaveBeenCalled();
    expect(d.markFailed.mock.calls.flatMap((c) => c[0])).toEqual(['s1', 's2', 's3']);
    expect(String(d.markFailed.mock.calls[0][1])).toContain('ladder');
    expect(d.markPublished).not.toHaveBeenCalled();
  });

  it('a reverted batch: every step is marked failed with a short error', async () => {
    const d = deps();
    d.createMarkets.mockRejectedValueOnce(new Error(`execution reverted: UnsupportedPolicy ${'x'.repeat(500)}`));
    const r = await publishUnit({ ladderId: 'L', intents: ladder }, d);
    expect(r.status).toBe('failed');
    expect(d.markFailed.mock.calls.flatMap((c) => c[0])).toHaveLength(3);
    expect(String(d.markFailed.mock.calls[0][1]).length).toBeLessThanOrEqual(200);
    expect(d.markPublished).not.toHaveBeenCalled();
  });

  it('a market missing from the receipt fails the unit; an index error is only a warning', async () => {
    const d = deps();
    d.createMarkets.mockResolvedValueOnce({ hash: '0xabc', blockNumber: 10n, addresses: new Map() });
    expect((await publishUnit({ ladderId: null, intents: [intent()] }, d)).status).toBe('failed');

    const d2 = deps();
    d2.indexMarket.mockRejectedValueOnce(new Error('db down'));
    const r = await publishUnit({ ladderId: null, intents: [intent()] }, d2);
    expect(r.status).toBe('published');
    expect(r.warnings.join(' ')).toContain('db down');
    expect(d2.markPublished.mock.calls.flatMap((c) => c[0])).toHaveLength(1);
  });
});

describe('publishUnit: idempotent when a transaction landed but the run did not record it (review A)', () => {
  const ladder = [intent({ id: 's1', ladderId: 'L', ladderStep: 1 }), intent({ id: 's2', ladderId: 'L', ladderStep: 2 })];
  const deps = () => {
    const lookup = vi.fn(async (ids: `0x${string}`[]) => new Map<string, `0x${string}` | null>(ids.map((id) => [id.toLowerCase(), null])));
    return {
      build: (i: XIntent, at: Date | null) => buildIntentMarket(i, at ?? NOW, { target, disputeBond: 25_000_000n, cryptoPolicyVersion: 1, reconcile: at === null }),
      now: () => NOW,
      createMarkets: vi.fn(async (markets: IntentMarket[]) => ({
        hash: '0xabc' as const, blockNumber: 10n,
        addresses: new Map(markets.map((m, n) => [m.marketId.toLowerCase(), `0x${String(n + 1).repeat(40)}` as `0x${string}`])),
      })),
      indexMarket: vi.fn<(market: IntentMarket, created: { blockNumber: bigint; contractAddress: `0x${string}` }) => Promise<void>>(async () => undefined),
      markPublished: vi.fn<(entries: { intentId: string; marketId: string }[]) => Promise<number>>(async (e) => e.length),
      markFailed: vi.fn<(ids: string[], error: string) => Promise<number>>(async (ids) => ids.length),
      lookupMarkets: lookup,
    };
  };
  const all = (ids: `0x${string}`[], present: (n: number) => boolean = () => true) =>
    new Map<string, `0x${string}` | null>(ids.map((id, n) => [id.toLowerCase(), present(n) ? `0x${String(n + 1).repeat(40)}` as `0x${string}` : null]));

  it('every market already on chain: no transaction, indexed and marked published', async () => {
    const d = deps();
    d.lookupMarkets.mockImplementationOnce(async (ids) => all(ids));
    const r = await publishUnit({ ladderId: 'L', intents: ladder }, d);
    expect(r.status).toBe('published');
    expect(d.createMarkets).not.toHaveBeenCalled();
    expect(d.indexMarket).toHaveBeenCalledTimes(2);
    expect(d.indexMarket.mock.calls[0][1].contractAddress).toBe(`0x${'1'.repeat(40)}`);
    expect(d.markPublished.mock.calls.flatMap((c) => c[0].map((e) => e.intentId))).toEqual(['s1', 's2']);
    expect(d.markFailed).not.toHaveBeenCalled();
  });

  it('a ladder only partly on chain: no transaction, every step failed with a clear reason', async () => {
    const d = deps();
    d.lookupMarkets.mockImplementationOnce(async (ids) => all(ids, (n) => n === 0));
    const r = await publishUnit({ ladderId: 'L', intents: ladder }, d);
    expect(r.status).toBe('failed');
    expect(d.createMarkets).not.toHaveBeenCalled();
    expect(d.markFailed.mock.calls.flatMap((c) => c[0])).toHaveLength(2);
    expect(String(d.markFailed.mock.calls[0][1])).toContain('partly on chain');
  });

  it('the existence check cannot be read: unknown, nothing sent, the rows stay approved', async () => {
    const d = deps();
    d.lookupMarkets.mockRejectedValueOnce(new Error('rpc down'));
    const r = await publishUnit({ ladderId: 'L', intents: ladder }, d);
    expect(r.status).toBe('unknown');
    expect(d.createMarkets).not.toHaveBeenCalled();
    expect(d.markFailed).not.toHaveBeenCalled();
    expect(d.markPublished).not.toHaveBeenCalled();
  });

  it('a receipt timeout after sending is unknown, not failed: the rows stay approved', async () => {
    const d = deps();
    d.createMarkets.mockRejectedValueOnce(new PublishPendingError('0xdef', 'timed out waiting for the receipt'));
    const r = await publishUnit({ ladderId: 'L', intents: ladder }, d);
    expect(r.status).toBe('unknown');
    expect(r.hash).toBe('0xdef');
    expect(d.markFailed).not.toHaveBeenCalled();
    expect(d.markPublished).not.toHaveBeenCalled();
  });

  it('the next run settles it: the markets are on chain now, so they are marked published', async () => {
    const d = deps();
    d.createMarkets.mockRejectedValueOnce(new PublishPendingError('0xdef', 'timed out'));
    d.lookupMarkets
      .mockImplementationOnce(async (ids) => all(ids, () => false))
      .mockImplementationOnce(async (ids) => all(ids));
    const r = await publishUnit({ ladderId: 'L', intents: ladder }, d);
    expect(r.status).toBe('published');
    expect(d.markPublished.mock.calls.flatMap((c) => c[0])).toHaveLength(2);
    expect(d.markFailed).not.toHaveBeenCalled();
  });

  it('a failure whose markets landed anyway (e.g. a duplicate revert) is published, never failed', async () => {
    const d = deps();
    d.createMarkets.mockRejectedValueOnce(new Error('execution reverted: DuplicateMarket()'));
    d.lookupMarkets
      .mockImplementationOnce(async (ids) => all(ids, () => false))
      .mockImplementationOnce(async (ids) => all(ids));
    const r = await publishUnit({ ladderId: 'L', intents: ladder }, d);
    expect(r.status).toBe('published');
    expect(d.markFailed).not.toHaveBeenCalled();
  });

  it('a successful receipt with an event missing and an unreadable factory is unknown, never failed', async () => {
    const d = deps();
    d.createMarkets.mockResolvedValueOnce({ hash: '0xabc', blockNumber: 10n, addresses: new Map() });
    d.lookupMarkets
      .mockImplementationOnce(async (ids) => all(ids, () => false))
      .mockRejectedValueOnce(new Error('rpc down'));
    const r = await publishUnit({ ladderId: 'L', intents: ladder }, d);
    expect(r.status).toBe('unknown');
    expect(r.hash).toBe('0xabc');
    expect(d.markFailed).not.toHaveBeenCalled();
    expect(d.markPublished).not.toHaveBeenCalled();
  });

  it('a plain failure with nothing on chain is still failed', async () => {
    const d = deps();
    d.createMarkets.mockRejectedValueOnce(new Error('execution reverted: UnsupportedPolicy()'));
    const r = await publishUnit({ ladderId: 'L', intents: ladder }, d);
    expect(r.status).toBe('failed');
    expect(d.markFailed.mock.calls.flatMap((c) => c[0])).toHaveLength(2);
  });
});

describe('ladders are complete and their status moves together (pre-live audit 1.2)', () => {
  const step = (id: string, ladderStep: number, over: Partial<XIntent> = {}) => intent({ id, ladderId: 'L', ladderStep, ...over });
  const member = (id: string, ladderStep: number, status = 'approved') => ({ id, ladderStep, status });
  const plan = (rows: XIntent[], members: { id: string; ladderStep: number; status: string }[]) =>
    planPublish(rows, [], { perRun: 3, page: 50, members: new Map([['L', members]]) });

  it('a ladder whose every member is approved and on the page is one complete unit', () => {
    const { units } = plan([step('a', 1), step('b', 2), step('c', 3)], [member('a', 1), member('b', 2), member('c', 3)]);
    expect(units).toHaveLength(1);
    expect(units[0].incomplete).toBeUndefined();
  });

  it('a three-step ladder with one step no longer approved is never published as two steps', () => {
    const { units } = plan([step('a', 1), step('b', 2)], [member('a', 1), member('b', 2), member('c', 3, 'failed')]);
    expect(units).toHaveLength(1);
    expect(units[0].incomplete).toMatch(/ladder incomplete: step 3 is failed/);
  });

  it('steps that are not 1..n, or a ladder of one, are incomplete', () => {
    expect(plan([step('a', 1), step('c', 3)], [member('a', 1), member('c', 3)]).units[0].incomplete).toMatch(/ladder incomplete: steps 1, 3/);
    expect(plan([step('a', 1)], [member('a', 1)]).units[0].incomplete).toMatch(/ladder incomplete/);
  });

  it('an approved step that is not on this page waits for the next run', () => {
    const { units } = plan([step('a', 1), step('b', 2)], [member('a', 1), member('b', 2), member('c', 3)]);
    expect(units).toHaveLength(0);
  });

  const deps = (onChain: (n: number) => boolean = () => false) => ({
    build: (i: XIntent, at: Date | null) => buildIntentMarket(i, at ?? NOW, { target, disputeBond: 25_000_000n, cryptoPolicyVersion: 1, reconcile: at === null }),
    now: () => NOW,
    createMarkets: vi.fn(async (markets: IntentMarket[]) => ({
      hash: '0xabc' as const, blockNumber: 10n,
      addresses: new Map(markets.map((m, n) => [m.marketId.toLowerCase(), `0x${String(n + 1).repeat(40)}` as `0x${string}`])),
    })),
    indexMarket: vi.fn<(market: IntentMarket) => Promise<void>>(async () => undefined),
    markPublished: vi.fn<(entries: { intentId: string; marketId: string }[]) => Promise<number>>(async (e) => e.length),
    markFailed: vi.fn<(ids: string[], error: string) => Promise<number>>(async (ids) => ids.length),
    lookupMarkets: vi.fn(async (ids: `0x${string}`[]) => new Map<string, `0x${string}` | null>(
      ids.map((id, n) => [id.toLowerCase(), onChain(n) ? `0x${String(n + 1).repeat(40)}` as `0x${string}` : null]))),
    beforeSend: vi.fn<() => Promise<string | null>>(async () => null),
  });
  const ladder = [step('s1', 1), step('s2', 2), step('s3', 3)];

  it('marks every step published in one write, and every step failed in one write', async () => {
    const d = deps();
    await publishUnit({ ladderId: 'L', intents: ladder }, d);
    expect(d.markPublished).toHaveBeenCalledTimes(1);
    expect(d.markPublished.mock.calls[0][0].map((e) => e.intentId)).toEqual(['s1', 's2', 's3']);
    const f = deps();
    f.createMarkets.mockRejectedValueOnce(new Error('execution reverted'));
    await publishUnit({ ladderId: 'L', intents: ladder }, f);
    expect(f.markFailed).toHaveBeenCalledTimes(1);
    expect(f.markFailed.mock.calls[0][0]).toEqual(['s1', 's2', 's3']);
  });

  it('an incomplete ladder sends nothing: failed whole when not on chain, reconciled when it already is', async () => {
    const d = deps();
    const r = await publishUnit({ ladderId: 'L', intents: ladder.slice(0, 2), incomplete: 'ladder incomplete: step 3 is failed' }, d);
    expect(r.status).toBe('failed');
    expect(d.createMarkets).not.toHaveBeenCalled();
    expect(d.beforeSend).not.toHaveBeenCalled();
    expect(d.markFailed.mock.calls[0]).toEqual([['s1', 's2'], 'ladder incomplete: step 3 is failed']);
    const on = deps(() => true);
    expect((await publishUnit({ ladderId: 'L', intents: ladder.slice(0, 2), incomplete: 'x' }, on)).status).toBe('published');
    expect(on.createMarkets).not.toHaveBeenCalled();
  });

  it('an interrupted write leaves the rows approved and the next run reconciles them without a second transaction', async () => {
    const d = deps();
    d.markPublished.mockRejectedValueOnce(new Error('connection reset'));
    const first = await publishUnit({ ladderId: 'L', intents: ladder }, d);
    expect(first.status).toBe('published');
    expect(first.warnings.join(' ')).toMatch(/not marked published: connection reset/);
    // Next run: the markets are on chain, the rows are still approved.
    const next = deps(() => true);
    expect((await publishUnit({ ladderId: 'L', intents: ladder }, next)).status).toBe('published');
    expect(next.createMarkets).not.toHaveBeenCalled();
    expect(next.beforeSend).not.toHaveBeenCalled();
    expect(next.markPublished.mock.calls[0][0]).toHaveLength(3);
  });

  it('a write that changes fewer rows than the unit (a concurrent run got there first) is reported, not retried', async () => {
    const d = deps();
    d.markPublished.mockResolvedValueOnce(0);
    const r = await publishUnit({ ladderId: 'L', intents: ladder }, d);
    expect(r.status).toBe('published');
    expect(r.warnings.join(' ')).toMatch(/no longer approved/);
  });

  it('two concurrent runs: the second one\'s batch reverts on the existing ids and it reconciles, never failing the ladder', async () => {
    let created = false;
    const shared = deps();
    shared.lookupMarkets.mockImplementation(async (ids) => new Map(ids.map((id, n) => [id.toLowerCase(), created ? `0x${String(n + 1).repeat(40)}` as `0x${string}` : null])));
    const first = { ...shared, createMarkets: vi.fn(async (markets: IntentMarket[]) => { created = true; return shared.createMarkets(markets); }) };
    const second = { ...shared, createMarkets: vi.fn(async () => { throw new Error('execution reverted: MarketExists'); }) };
    const [a, b] = await Promise.all([publishUnit({ ladderId: 'L', intents: ladder }, first), publishUnit({ ladderId: 'L', intents: ladder }, second)]);
    expect([a.status, b.status]).toEqual(['published', 'published']);
    expect(shared.markFailed).not.toHaveBeenCalled();
  });
});

describe('publication reconciles on-chain markets before funding or readiness (pre-live audit 1.5)', () => {
  const deps = (onChain: boolean, skip: string | null = null) => ({
    build: (i: XIntent, at: Date | null) => buildIntentMarket(i, at ?? NOW, { target, disputeBond: 25_000_000n, cryptoPolicyVersion: 1, reconcile: at === null }),
    now: () => NOW,
    createMarkets: vi.fn(async (markets: IntentMarket[]) => ({
      hash: '0xabc' as const, blockNumber: 10n, addresses: new Map(markets.map((m) => [m.marketId.toLowerCase(), `0x${'1'.repeat(40)}` as `0x${string}`])),
    })),
    indexMarket: vi.fn(async () => undefined),
    markPublished: vi.fn<(entries: { intentId: string; marketId: string }[]) => Promise<number>>(async (e) => e.length),
    markFailed: vi.fn<(ids: string[], error: string) => Promise<number>>(async (ids) => ids.length),
    lookupMarkets: vi.fn(async (ids: `0x${string}`[]) => new Map<string, `0x${string}` | null>(ids.map((id) => [id.toLowerCase(), onChain ? `0x${'1'.repeat(40)}` as `0x${string}` : null]))),
    beforeSend: vi.fn<() => Promise<string | null>>(async () => skip),
  });

  it('a market already on chain is published without the funding, approve or readiness step, even past its window', async () => {
    const d = deps(true, 'USDC balance too low');
    const late = intent({ deadline: '2026-01-01' }); // the window has long closed
    const r = await publishUnit({ ladderId: null, intents: [late] }, d);
    expect(r.status).toBe('published');
    expect(d.beforeSend).not.toHaveBeenCalled();
    expect(d.createMarkets).not.toHaveBeenCalled();
  });

  it('a new market runs the pre-send step; a reason from it skips the unit and leaves it approved', async () => {
    const d = deps(false, 'USDC balance too low');
    const r = await publishUnit({ ladderId: null, intents: [intent()] }, d);
    expect(r).toMatchObject({ status: 'skipped', error: 'USDC balance too low' });
    expect(d.createMarkets).not.toHaveBeenCalled();
    expect(d.markFailed).not.toHaveBeenCalled();
    const ok = deps(false);
    expect((await publishUnit({ ladderId: null, intents: [intent()] }, ok)).status).toBe('published');
    expect(ok.beforeSend).toHaveBeenCalledTimes(1);
  });
});

describe('shouldStartUnit: stop starting units with under 35 s of the function left (review A)', () => {
  it('starts a unit only while at least 35 s of maxDuration remain', () => {
    expect(shouldStartUnit(0, 0, 60)).toBe(true);
    expect(shouldStartUnit(0, 25_000, 60)).toBe(true);
    expect(shouldStartUnit(0, 25_001, 60)).toBe(false);
    expect(shouldStartUnit(1_000, 40_000, 60)).toBe(false);
  });
});

describe('shouldStartUnit: a unit that needs approve then create needs two receipt waits', () => {
  it('needs 35 s for create alone and 60 s with approve', () => {
    expect(unitTimeNeededMs(false)).toBe(35_000);
    expect(unitTimeNeededMs(true)).toBe(60_000);
  });
  it('refuses an approve unit that no longer fits, while a create-only unit still fits', () => {
    expect(shouldStartUnit(0, 60_000, 120, true)).toBe(true);
    expect(shouldStartUnit(0, 60_001, 120, true)).toBe(false);
    expect(shouldStartUnit(0, 60_001, 120, false)).toBe(true);
    expect(shouldStartUnit(0, 85_001, 120, false)).toBe(false);
  });
});

describe('checkLiquidityBounds: limits read from the factory', () => {
  const bounds = { min: 1_000n, max: 10_000_000n };
  it('accepts 0 and amounts inside the on-chain limits', () => {
    expect(checkLiquidityBounds(0n, bounds)).toEqual({ ok: true });
    expect(checkLiquidityBounds(5_000_000n, bounds)).toEqual({ ok: true });
    expect(checkLiquidityBounds(10_000_000n, bounds)).toEqual({ ok: true });
  });
  it('refuses an amount above the on-chain max even when it is under the static sanity bound', () => {
    const r = checkLiquidityBounds(10_000_001n, bounds);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('maxInitialLiquidity');
  });
  it('refuses an amount at or below the on-chain minimum', () => {
    expect(checkLiquidityBounds(1_000n, bounds).ok).toBe(false);
  });
});

describe('intentInitialLiquidity: X_INTENTS_INITIAL_LIQUIDITY_USDC', () => {
  const parse = (v: string | undefined) => intentInitialLiquidity({ X_INTENTS_INITIAL_LIQUIDITY_USDC: v } as unknown as NodeJS.ProcessEnv);

  it('unset, empty and 0 mean no liquidity', () => {
    expect(parse(undefined)).toEqual({ ok: true, amount: 0n });
    expect(parse('')).toEqual({ ok: true, amount: 0n });
    expect(parse('  ')).toEqual({ ok: true, amount: 0n });
    expect(parse('0')).toEqual({ ok: true, amount: 0n });
    expect(parse('0.000000')).toEqual({ ok: true, amount: 0n });
  });

  it('parses decimal USDC into 6-decimal units', () => {
    expect(parse('5')).toEqual({ ok: true, amount: 5_000_000n });
    expect(parse('0.5')).toEqual({ ok: true, amount: 500_000n });
    expect(parse('12.345678')).toEqual({ ok: true, amount: 12_345_678n });
    expect(parse(' 5 ')).toEqual({ ok: true, amount: 5_000_000n });
    expect(parse('0.001001')).toEqual({ ok: true, amount: 1_001n });
    expect(parse('1000')).toEqual({ ok: true, amount: 1_000_000_000n });
  });

  it('rejects anything that is not a plain non-negative decimal', () => {
    for (const bad of ['abc', '-1', '+5', '1e3', '0x10', '1,5', '5 USDC', '.', '5.']) {
      const r = parse(bad);
      expect(r.ok, bad).toBe(false);
    }
  });

  it('rejects more than 6 decimals', () => {
    expect(parse('1.0000001').ok).toBe(false);
  });

  it('rejects amounts the factory reverts on: 0 < amount <= 1000 units (0.001 USDC)', () => {
    expect(parse('0.000001').ok).toBe(false);
    expect(parse('0.001').ok).toBe(false);
    expect(parse('0.001001').ok).toBe(true);
  });

  it('rejects more than 1000 USDC and says why', () => {
    const r = parse('1000.000001');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/1000/);
    expect(parse('5000').ok).toBe(false);
  });

  it('reads process.env by default', () => {
    const previous = process.env.X_INTENTS_INITIAL_LIQUIDITY_USDC;
    try {
      process.env.X_INTENTS_INITIAL_LIQUIDITY_USDC = '2';
      expect(intentInitialLiquidity()).toEqual({ ok: true, amount: 2_000_000n });
    } finally {
      if (previous === undefined) delete process.env.X_INTENTS_INITIAL_LIQUIDITY_USDC;
      else process.env.X_INTENTS_INITIAL_LIQUIDITY_USDC = previous;
    }
  });
});

describe('initial liquidity in the market params', () => {
  it('defaults to 0 and carries the configured amount into createMarkets params', () => {
    expect(creationParams(build(intent())).initialLiquidity).toBe(0n);
    const r = buildIntentMarket(intent(), NOW, { target, disputeBond: 25_000_000n, initialLiquidity: 5_000_000n });
    if (!r.ok) throw new Error(r.error);
    expect(creationParams(r.market).initialLiquidity).toBe(5_000_000n);
  });

  it('with no option, reads the env and fails closed on an invalid setting (never 0 silently)', () => {
    const previous = process.env.X_INTENTS_INITIAL_LIQUIDITY_USDC;
    try {
      process.env.X_INTENTS_INITIAL_LIQUIDITY_USDC = '3';
      const ok = buildIntentMarket(intent(), NOW, { target, disputeBond: 25_000_000n });
      expect(ok.ok && ok.market.initialLiquidity).toBe(3_000_000n);
      process.env.X_INTENTS_INITIAL_LIQUIDITY_USDC = 'lots';
      const bad = buildIntentMarket(intent(), NOW, { target, disputeBond: 25_000_000n });
      expect(bad.ok).toBe(false);
      if (!bad.ok) expect(bad.error).toMatch(/X_INTENTS_INITIAL_LIQUIDITY_USDC/);
    } finally {
      if (previous === undefined) delete process.env.X_INTENTS_INITIAL_LIQUIDITY_USDC;
      else process.env.X_INTENTS_INITIAL_LIQUIDITY_USDC = previous;
    }
  });
});

describe('intentFundingPlan: operator USDC for a unit', () => {
  it('needs nothing when no liquidity is configured', () => {
    expect(intentFundingPlan({ amount: 0n, marketCount: 3, balance: 0n, allowance: 0n })).toEqual({ ok: true, total: 0n, needsApprove: false });
  });

  it('total is amount times markets; enough balance and allowance means no approve', () => {
    expect(intentFundingPlan({ amount: 5_000_000n, marketCount: 3, balance: 15_050_000n, allowance: 15_000_000n }))
      .toEqual({ ok: true, total: 15_000_000n, needsApprove: false });
  });

  it('skips the unit when the balance is below the total', () => {
    const r = intentFundingPlan({ amount: 5_000_000n, marketCount: 3, balance: 14_999_999n, allowance: 99_000_000n });
    expect(r).toEqual({ ok: false, reason: 'operator USDC below liquidity for this unit' });
  });

  it('keeps 0.05 USDC for gas: Arc pays gas from the same USDC balance (review)', () => {
    expect(intentFundingPlan({ amount: 5_000_000n, marketCount: 3, balance: 15_000_000n, allowance: 15_000_000n }).ok).toBe(false);
    expect(intentFundingPlan({ amount: 5_000_000n, marketCount: 3, balance: 15_049_999n, allowance: 15_000_000n }).ok).toBe(false);
    expect(intentFundingPlan({ amount: 5_000_000n, marketCount: 3, balance: 15_050_000n, allowance: 15_000_000n }).ok).toBe(true);
  });

  it('asks for an approve of the total when the allowance is short', () => {
    expect(intentFundingPlan({ amount: 5_000_000n, marketCount: 2, balance: 50_000_000n, allowance: 9_999_999n }))
      .toEqual({ ok: true, total: 10_000_000n, needsApprove: true });
  });
});

describe('buildIntentMarket with X_INTENTS_V2 (outcome window checked again at publication)', () => {
  const event = (deadlineTime: string) => intent({ deadline: deadlineTime.slice(0, 10), deadlineTime });
  it('refuses an approved intent now under 24 hours away or a year or more away; accepts exactly 24 hours', () => {
    vi.stubEnv('X_INTENTS_V2', 'true');
    try {
      expect(buildIntentMarket(event('2026-12-06T11:59:00Z'), NOW, { target, initialLiquidity: 0n }))
        .toEqual({ ok: false, error: expect.stringContaining('at least 24 hours') });
      expect(buildIntentMarket(event('2026-12-06T12:00:00Z'), NOW, { target, initialLiquidity: 0n }).ok).toBe(true);
      expect(buildIntentMarket(event('2027-12-05T12:00:00Z'), NOW, { target, initialLiquidity: 0n }))
        .toEqual({ ok: false, error: expect.stringContaining('under one year') });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('pins the on-chain terms of a sample intent', () => {
    const built = buildIntentMarket(intent(), NOW, { target, initialLiquidity: 0n });
    expect(built.ok && { termsHash: built.market.termsHash, sourceHash: built.market.resolutionSourceHash, ancillary: built.market.ancillaryData }).toMatchSnapshot();
  });

  it('keeps the terms hash of an already approved intent unchanged by the V2 code (retries publish the same terms)', () => {
    const before = buildIntentMarket(intent(), NOW, { target, initialLiquidity: 0n });
    vi.stubEnv('X_INTENTS_V2', 'true');
    try {
      const after = buildIntentMarket(intent(), NOW, { target, initialLiquidity: 0n });
      expect(before.ok && after.ok && after.market.termsHash === before.market.termsHash && after.market.marketId === before.market.marketId).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('priceTwinsToFail: never a second price market with the same coin, threshold and time', () => {
  it('fails an approved twin of a published market, and the later of two approved twins', () => {
    const live = price({ id: 'pub', status: 'published', question: 'Will Bitcoin be at or above $50,000 at midnight UTC on December 31, 2026?' });
    const a = price({ id: 'a', status: 'approved' });
    const b = price({ id: 'b', status: 'approved', question: 'BTC at or above $50K at 00:00 UTC Dec 31, 2026?' });
    const fails = priceTwinsToFail([a, b], [live]);
    expect(fails.get('a')).toMatch(/same coin, threshold and time as published intent pub/);
    expect(fails.get('b')).toMatch(/same coin, threshold and time as published intent pub/);
    const twins = priceTwinsToFail([a, b], []);
    expect([...twins.keys()]).toEqual(['b']);
    expect(twins.get('b')).toMatch(/approved intent a/);
  });

  it('leaves ladder steps, other times, events and the published row itself alone', () => {
    const live = price({ id: 'pub', status: 'published' });
    expect(priceTwinsToFail([price({ id: 'l1', threshold: 55_000 }), price({ id: 'l2', threshold: 60_000 })], [live]).size).toBe(0);
    expect(priceTwinsToFail([price({ id: 't', deadlineTime: '2026-12-31T12:00:00Z' })], [live]).size).toBe(0);
    expect(priceTwinsToFail([intent({ id: 'e' }), intent({ id: 'f' })], []).size).toBe(0);
    expect(priceTwinsToFail([price({ id: 'pub' })], [live]).size).toBe(0);
  });
});

describe('planPublish: duplicates are judged per publish unit (audit 1.1)', () => {
  const step = (id: string, ladderId: string, ladderStep: number, threshold: number) =>
    price({ id, ladderId, ladderStep, threshold, question: `Will BTC be at or above $${threshold.toLocaleString('en-US')} at 00:00 UTC Dec 31, 2026?`,
      rule: `YES if the CoinGecko BTC/USD price at 2026-12-31 00:00 UTC is at or above $${threshold.toLocaleString('en-US')}.` });

  it('a two-step ladder with one duplicate step publishes neither step', () => {
    const live = step('pub', 'OLD', 1, 50_000);
    const plan = planPublish([step('l1', 'L', 1, 50_000), step('l2', 'L', 2, 55_000)], [{ ...live, status: 'published' }], { perRun: 3, page: 12 });
    expect(plan.units).toEqual([]);
    expect(Object.fromEntries(plan.duplicates.map((d) => [d.intentId, d.reason]))).toEqual({
      l1: expect.stringMatching(/same coin, threshold and time as published intent pub/),
      l2: expect.stringMatching(/ladder not published: step 1 is a duplicate/),
    });
  });

  it('a ladder that straddles a full page waits, even when a duplicate was removed from the page', () => {
    const live = price({ id: 'pub', status: 'published' });
    const rows = [price({ id: 'd' }), intent({ id: 'a' }), intent({ id: 'L1', ladderId: 'L', ladderStep: 1 }), intent({ id: 'L2', ladderId: 'L', ladderStep: 2 })];
    const plan = planPublish(rows, [live], { perRun: 3, page: 4 });
    expect(plan.units.map((u) => u.intents.map((i) => i.id))).toEqual([['a']]);
    expect(plan.duplicates.map((d) => d.intentId)).toEqual(['d']);
  });

  it('duplicate units take no publish slot', () => {
    const live = price({ id: 'pub', status: 'published' });
    const plan = planPublish([price({ id: 'd' }), intent({ id: 'a' }), intent({ id: 'b' }), intent({ id: 'c' })], [live], { perRun: 3, page: 12 });
    expect(plan.units.map((u) => u.intents[0].id)).toEqual(['a', 'b', 'c']);
  });
});

describe('price terms are enforced at publication (audit 1.2)', () => {
  const err = (over: Partial<XIntent>) => {
    const r = buildIntentMarket(price(over), NOW, { target, disputeBond: 25_000_000n, cryptoPolicyVersion: 1 });
    return r.ok ? null : r.error;
  };

  it('refuses a title whose time disagrees with the oracle observation', () => {
    expect(err({ question: 'Will BTC be at or above $50,000 at 09:00 UTC Dec 31, 2026?' })).toMatch(/09:00.*00:00 UTC/);
  });

  it('refuses another date, another asset, another venue or another comparator', () => {
    expect(err({ question: 'Will BTC be at or above $50,000 at 00:00 UTC Dec 30, 2026?' })).toMatch(/date/);
    expect(err({ question: 'Will ETH be at or above $50,000 at 00:00 UTC Dec 31, 2026?' })).toMatch(/ETH/);
    expect(err({ question: 'Will Bitcoin be at or above $50,000 on Coinbase at 00:00 UTC Dec 31, 2026?' })).toMatch(/Coinbase/);
    expect(err({ question: 'Will BTC be below $50,000 at 00:00 UTC Dec 31, 2026?' })).toMatch(/at-or-above/);
  });

  it('keeps wording that gives an equivalent local time alongside UTC', () => {
    expect(err({ question: 'Will BTC be at or above $50,000 at 00:00 UTC Dec 31, 2026 (7:00 PM ET Dec 30)?' })).toBeNull();
  });

  it('refuses at publication what the independent audit (phase 7) found: seconds, numeric dates, midnight', () => {
    expect(err({ question: 'Will BTC be at or above $50,000 at 00:00:59 UTC Dec 31, 2026?' })).toMatch(/00:00:59 UTC/);
    expect(err({ question: 'Will BTC be at or above $50,000 at 00:00 UTC 01/01/2027?' })).toMatch(/2027-01-01/);
    expect(err({ question: 'Will Bitcoin be at or above $50,000 at midnight UTC on December 31, 2026?' })).toMatch(/"midnight" is ambiguous/);
  });
});

describe('publishUnit: a retry is reconciled before any time check (audit 1.3)', () => {
  const close = Date.parse('2026-12-07T23:59:59Z');
  const event = intent({ id: 'r1', deadline: '2026-12-07', deadlineTime: null });
  const T0 = new Date(close - 30 * 3_600_000); // 30 h before the close: inside the window
  const T1 = new Date(close - 20 * 3_600_000); // the retry, under 24 h before: a new market would be refused
  const deps = (clock: { now: Date }, onChain: () => boolean | 'error') => ({
    now: vi.fn(() => clock.now),
    build: vi.fn((i: XIntent, at: Date | null) => buildIntentMarket(i, at ?? clock.now, { target, disputeBond: 25_000_000n, cryptoPolicyVersion: 1, reconcile: at === null })),
    createMarkets: vi.fn(async (markets: IntentMarket[]) => ({
      hash: '0xabc' as const, blockNumber: 10n, addresses: new Map(markets.map((m) => [m.marketId.toLowerCase(), `0x${'1'.repeat(40)}` as `0x${string}`])),
    })),
    indexMarket: vi.fn(async () => undefined),
    markPublished: vi.fn(async (e: { intentId: string; marketId: string }[]) => e.length),
    markFailed: vi.fn(async (ids: string[]) => ids.length),
    lookupMarkets: vi.fn(async (ids: `0x${string}`[]) => {
      const state = onChain();
      if (state === 'error') throw new Error('rpc down');
      return new Map<string, `0x${string}` | null>(ids.map((id) => [id.toLowerCase(), state ? `0x${'1'.repeat(40)}` as `0x${string}` : null]));
    }),
  });

  it('looks up the deterministic market id, which matches the built market', async () => {
    const d = deps({ now: T0 }, () => false);
    await publishUnit({ ladderId: null, intents: [event] }, d);
    expect(d.lookupMarkets.mock.calls[0][0]).toEqual([intentMarketId('r1')]);
    expect(d.createMarkets.mock.calls[0][0][0].marketId).toBe(intentMarketId('r1'));
  });

  it('a receipt timeout, then a retry after the 24-hour boundary: the landed market is published, not failed', async () => {
    const clock = { now: T0 };
    let landed = false;
    const d = deps(clock, () => landed);
    d.createMarkets.mockImplementationOnce(async () => { landed = true; throw new PublishPendingError('0xdef', 'timed out'); });
    // The follow-up read right after the timeout does not see it yet.
    d.lookupMarkets
      .mockImplementationOnce(async (ids) => new Map(ids.map((id) => [id.toLowerCase(), null])))
      .mockImplementationOnce(async (ids) => new Map(ids.map((id) => [id.toLowerCase(), null])));
    expect((await publishUnit({ ladderId: null, intents: [event] }, d)).status).toBe('unknown');
    clock.now = T1;
    const retry = await publishUnit({ ladderId: null, intents: [event] }, d);
    expect(retry.status).toBe('published');
    expect(d.createMarkets).toHaveBeenCalledTimes(1);
    expect(d.markFailed).not.toHaveBeenCalled();
    expect(d.markPublished).toHaveBeenCalledWith([{ intentId: 'r1', marketId: intentMarketId('r1') }]);
  });

  it('an unreadable factory after the boundary keeps the retryable state', async () => {
    const d = deps({ now: T1 }, () => 'error');
    const r = await publishUnit({ ladderId: null, intents: [event] }, d);
    expect(r.status).toBe('unknown');
    expect(d.markFailed).not.toHaveBeenCalled();
    expect(d.createMarkets).not.toHaveBeenCalled();
  });

  it('a new transaction is checked with a fresh clock right before sending', async () => {
    const clock = { now: T0 };
    const d = deps(clock, () => false);
    // The clock passes the boundary while the factory is read.
    d.lookupMarkets.mockImplementationOnce(async (ids) => { clock.now = T1; return new Map(ids.map((id) => [id.toLowerCase(), null])); });
    const r = await publishUnit({ ladderId: null, intents: [event] }, d);
    expect(r.status).toBe('failed');
    expect(r.error).toMatch(/24 hours|outcome window/);
    expect(d.createMarkets).not.toHaveBeenCalled();
  });
});

describe('publishUnit: a market found on chain is verified before it is recorded (independent audit, phase 8)', () => {
  const FACTORY = `0x${'f'.repeat(40)}` as `0x${string}`;
  const ladder = [intent({ id: 'v1', ladderId: 'L', ladderStep: 1 }), intent({ id: 'v2', ladderId: 'L', ladderStep: 2 })];
  const build = (i: XIntent, at: Date | null) => buildIntentMarket(i, at ?? NOW, { target, disputeBond: 25_000_000n, cryptoPolicyVersion: 1, reconcile: at === null });
  const termsOf = (m: IntentMarket, over: Partial<OnChainTerms> = {}): OnChainTerms => ({
    marketId: m.marketId, factory: FACTORY, closeTime: m.closeTime, termsHash: m.termsHash, resolutionSourceHash: m.resolutionSourceHash,
    ancillaryDataHash: keccak256(m.ancillaryData), categoryId: m.categoryId, oraclePolicyId: m.oraclePolicyId, ...over,
  });
  const addressOf = (n: number) => `0x${String(n + 1).repeat(40)}` as `0x${string}`;
  const deps = (over: (n: number) => Partial<OnChainTerms> = () => ({})) => {
    const byAddress = new Map(ladder.map((i, n) => {
      const m = (build(i, null) as { ok: true; market: IntentMarket }).market;
      return [addressOf(n), termsOf(m, over(n))] as const;
    }));
    return {
      build, now: () => NOW,
      createMarkets: vi.fn(async (): Promise<never> => { throw new Error('reverted'); }),
      indexMarket: vi.fn<(market: IntentMarket, created: { blockNumber: bigint; contractAddress: `0x${string}` }) => Promise<void>>(async () => undefined),
      markPublished: vi.fn<(entries: { intentId: string; marketId: string }[]) => Promise<number>>(async (e) => e.length),
      markFailed: vi.fn<(ids: string[], error: string) => Promise<number>>(async (ids) => ids.length),
      lookupMarkets: vi.fn(async (ids: `0x${string}`[]) => new Map<string, `0x${string}` | null>(ids.map((id, n) => [id.toLowerCase(), addressOf(n)]))),
      readMarketTerms: vi.fn(async (address: `0x${string}`) => byAddress.get(address)!),
      factory: FACTORY,
    };
  };

  it('same identity and terms: published, with no transaction', async () => {
    const d = deps();
    const r = await publishUnit({ ladderId: 'L', intents: ladder }, d);
    expect(r.status).toBe('published');
    expect(d.readMarketTerms).toHaveBeenCalledTimes(2);
    expect(d.createMarkets).not.toHaveBeenCalled();
    expect(r.warnings).toEqual([]);
  });

  it.each([
    ['terms', { termsHash: `0x${'a'.repeat(64)}` }],
    ['close time', { closeTime: 1n }],
    ['factory', { factory: `0x${'e'.repeat(40)}` }],
    ['resolution source', { resolutionSourceHash: `0x${'b'.repeat(64)}` }],
    ['ancillary data', { ancillaryDataHash: `0x${'c'.repeat(64)}` }],
    ['oracle policy', { oraclePolicyId: 99 }],
  ] as const)('a different %s on one ladder step: the whole ladder fails for operator review, nothing indexed or published', async (field, over) => {
    const d = deps((n) => (n === 1 ? over as Partial<OnChainTerms> : {}));
    const r = await publishUnit({ ladderId: 'L', intents: ladder }, d);
    expect(r.status).toBe('failed');
    expect(r.error).toMatch(new RegExp(`on chain with different terms: operator review needed \\(XINTENT-v2: ${field} differ\\)`));
    expect(d.markFailed.mock.calls.flatMap((c) => c[0])).toEqual(['v1', 'v2']);
    expect(d.indexMarket).not.toHaveBeenCalled();
    expect(d.markPublished).not.toHaveBeenCalled();
    expect(d.createMarkets).not.toHaveBeenCalled();
  });

  it('terms that cannot be read: unknown, the rows stay approved, nothing sent', async () => {
    const d = deps();
    d.readMarketTerms.mockRejectedValueOnce(new Error('rpc down'));
    const r = await publishUnit({ ladderId: 'L', intents: ladder }, d);
    expect(r.status).toBe('unknown');
    expect(d.markFailed).not.toHaveBeenCalled();
    expect(d.markPublished).not.toHaveBeenCalled();
    expect(d.createMarkets).not.toHaveBeenCalled();
  });

  it('after a failed send, markets the factory then reports are verified too', async () => {
    const d = deps((n) => (n === 0 ? { termsHash: `0x${'d'.repeat(64)}` } : {}));
    d.lookupMarkets.mockImplementationOnce(async (ids) => new Map(ids.map((id) => [id.toLowerCase(), null])));
    const r = await publishUnit({ ladderId: 'L', intents: ladder }, d);
    expect(d.createMarkets).toHaveBeenCalledTimes(1);
    expect(r.status).toBe('failed');
    expect(r.error).toMatch(/XINTENT-v1: terms differ/);
  });

  it('without a reader the old behaviour stays, with a warning', async () => {
    const { readMarketTerms: _r, ...d } = deps();
    void _r;
    const r = await publishUnit({ ladderId: 'L', intents: ladder }, d);
    expect(r.status).toBe('published');
    expect(r.warnings).toContain('on-chain terms not verified: no reader configured');
  });

  it('termsMismatches compares ids and hashes without regard to case', () => {
    const m = (build(ladder[0], null) as { ok: true; market: IntentMarket }).market;
    const t = termsOf(m);
    expect(termsMismatches(m, { ...t, marketId: t.marketId.toUpperCase().replace('0X', '0x') as `0x${string}` }, FACTORY)).toEqual([]);
  });
});
