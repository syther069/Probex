import { describe, expect, it, vi } from 'vitest';
import legacyScan from './fixtures/xai/x-intents-scan-2026-12-05.json';
import kalshiSearch from './fixtures/providers/kalshi-search-2026-12-05.json';
import polymarketSearch from './fixtures/providers/polymarket-search-2026-12-05.json';
import { parseScan } from '@/lib/x-intents-scan';
import {
  checkVenues, deadlineCompatible, findVenueMatch, kalshiYesPrice, matchScore, parseKalshiSearch, parsePolymarketSearch, pickVenueMatch,
  searchKalshi, searchPolymarket, venueQueries, venueQuery, venueTokens, type VenueFetch, type VenueMarket,
} from '@/lib/x-intents-venue';

const markets = parseScan('markets', legacyScan.markets.text).candidates;
const world = parseScan('world', legacyScan.geopolitics.text).candidates;
const trending = parseScan('trending', legacyScan.trending.text).candidates;
const fed = markets[1];
const btc = markets[0];
const shutdown = world[1];
const cybertruck = trending[1];

const kalshi = kalshiSearch.responses as Record<string, unknown>;
const polymarket = polymarketSearch.responses as Record<string, unknown>;

/** Serves the recorded responses; no network. Unknown queries get an empty result. */
const fixtureFetch = vi.fn<VenueFetch>(async (url) => {
  const u = new URL(url);
  const body = u.hostname.includes('kalshi')
    ? kalshi[u.searchParams.get('query') ?? ''] ?? { current_page: [] }
    : polymarket[u.searchParams.get('q') ?? ''] ?? { events: [] };
  return new Response(JSON.stringify(body), { status: 200 });
});

describe('words and queries', () => {
  it('folds synonyms, units and dates', () => {
    expect(venueTokens('Will the Federal Reserve hike rates by 25bps at their Dec 2026 meeting?'))
      .toEqual(['fed', 'raise', 'rate', '25', 'bps', 'december', '2026', 'meeting']);
    expect(venueTokens('raise the range by 25 basis points by December 9, 2026')).toEqual(['raise', 'range', '25', 'bps', 'december', '2026']);
    expect(venueTokens('Bitcoin above $50,000 or $50k')).toEqual(['bitcoin', 'above', '50000']);
    expect(venueTokens('Will the US government be shut down?')).toEqual(['us', 'government', 'shutdown']);
    expect(venueTokens('NVIDIA Form 10-Q at 00:00 UTC')).toEqual(['nvidia', 'form', '10q']);
  });

  it('builds short search phrases from the question and the topic', () => {
    expect(venueQuery(fed.question)).toBe('federal reserve raise funds');
    expect(venueQueries(fed)).toEqual(['federal reserve raise funds', 'federal reserve rate decision']);
    expect(venueQueries({ question: 'Will it?', topic: 'Tesla Robotaxi' })).toEqual(['tesla robotaxi']);
  });

  it('scores keyword overlap and refuses different thresholds', () => {
    const q = 'Will the Federal Reserve raise the federal funds target range by 25 basis points by December 9, 2026?';
    expect(matchScore(q, 'Will the Federal Reserve Hike rates by 25bps at their December 2026 meeting?')).toBeCloseTo(0.6);
    expect(matchScore(q, 'Will the Federal Reserve Hike rates by 0bps at their December 2026 meeting?')).toBe(0);
    expect(matchScore('Will Bitcoin be above $50,000 on Dec 31?', 'Bitcoin above $45,000 on December 31?')).toBe(0);
    // Shared month and coin only: not the same question.
    expect(matchScore(btc.question, 'Quantum breaks Bitcoin by December 31, 2026?')).toBe(0);
  });

  it('keeps the minus sign: -0.2 is not 0.2', () => {
    const draft = 'Will the BLS report that the CPI rise at least 0.2 percent month over month in November 2026?';
    expect(matchScore(draft, 'Will CPI rise more than -0.2% in November 2026?')).toBe(0);
    expect(matchScore(draft, 'Will CPI rise more than 0.2% in November 2026?')).toBeGreaterThan(0);
    expect(venueTokens('rise more than -0.2%')).toContain('¬0.2');
    // Ranges and hyphenated words are not negatives.
    expect(matchScore('Will the Fed set the target range at 4.00-4.25 percent?', 'Fed target range 4.25 percent December')).toBeGreaterThan(0);
  });

  it('checks the deadline window (±7 days)', () => {
    const c = { deadline: '2026-12-09', deadlineTime: null };
    expect(deadlineCompatible(c, '2026-12-09T18:59:00Z')).toBe(true);
    expect(deadlineCompatible(c, '2026-12-16T18:00:00Z')).toBe(true);
    expect(deadlineCompatible(c, '2026-12-18T00:00:00Z')).toBe(false);
    expect(deadlineCompatible(c, '2026-11-30T00:00:00Z')).toBe(false);
    expect(deadlineCompatible(c, null)).toBe(false);
  });
});

describe('parsers', () => {
  it('reads Kalshi search markets with prices from the dollar fields', () => {
    const list = parseKalshiSearch(kalshi['federal reserve rate decision']);
    const h25 = list.find((m) => m.title === 'Will the Federal Reserve Hike rates by 25bps at their December 2026 meeting?');
    expect(h25).toEqual({
      venue: 'kalshi', url: 'https://kalshi.com/markets/kxfeddecision', title: h25!.title, yesPrice: 0.965, closesAt: '2026-12-09T18:59:00Z', volume24hUsd: null, liquidityUsd: null,
    });
    expect(list.every((m) => m.yesPrice === null || (m.yesPrice >= 0 && m.yesPrice <= 1))).toBe(true);
  });

  it('prices Kalshi from a tight book, else the last trade, else null', () => {
    expect(kalshiYesPrice({ yes_bid_dollars: '0.2000', yes_ask_dollars: '0.2100', last_price_dollars: '0.3' })).toBe(0.205);
    expect(kalshiYesPrice({ yes_bid_dollars: '0.0100', yes_ask_dollars: '0.9000', last_price_dollars: '0.3000' })).toBe(0.3);
    expect(kalshiYesPrice({ yes_bid: 40, yes_ask: 44 })).toBe(0.42);
    expect(kalshiYesPrice({})).toBeNull();
  });

  it('skips settled Kalshi markets', () => {
    const payload = { current_page: [{ series_ticker: 'S', markets: [{ title: 'Done?', result: 'yes', close_ts: '2026-12-09T00:00:00Z' }] }] };
    expect(parseKalshiSearch(payload)).toEqual([]);
  });

  it('reads Polymarket binary markets and the Yes price', () => {
    const list = parsePolymarketSearch(polymarket['bitcoin above binance btcusdt']);
    expect(list.length).toBeGreaterThan(0);
    const first = list[0];
    expect(first.venue).toBe('polymarket');
    expect(first.url).toMatch(/^https:\/\/polymarket\.com\/event\/bitcoin-above-on-december-5-2026$/);
    expect(first.title).toMatch(/Bitcoin/);
    expect(first.yesPrice).not.toBeNull();
  });

  it('skips non-binary, closed and malformed Polymarket markets', () => {
    const payload = { events: [{ slug: 'e', markets: [
      { question: 'Multi?', outcomes: '["A","B","C"]', outcomePrices: '["0.2","0.3","0.5"]', endDate: '2026-12-09T00:00:00Z' },
      { question: 'Closed?', closed: true, outcomes: '["Yes","No"]', outcomePrices: '["0.2","0.8"]' },
      { question: 'Reversed?', outcomes: '["No","Yes"]', outcomePrices: '["0.7","0.3"]', endDate: '2026-12-09T00:00:00Z' },
      { question: 'Bad prices?', outcomes: 'not json', outcomePrices: 'x' },
    ] }] };
    expect(parsePolymarketSearch(payload)).toEqual([
      { venue: 'polymarket', url: 'https://polymarket.com/event/e', title: 'Reversed?', yesPrice: 0.3, closesAt: '2026-12-09T00:00:00Z', volume24hUsd: null, liquidityUsd: null },
    ]);
  });

  it('never throws on junk', () => {
    for (const junk of [null, undefined, 'x', 42, {}, { current_page: 'x' }, { current_page: [null, { series_ticker: 'S', markets: [null] }] }, { events: [null, 1, { slug: 'e', markets: [null] }] }]) {
      expect(parseKalshiSearch(junk)).toEqual([]);
      expect(parsePolymarketSearch(junk)).toEqual([]);
    }
  });
});

describe('search', () => {
  it('queries the public endpoints with the encoded phrase', async () => {
    const fetchFn = vi.fn<VenueFetch>(async () => new Response(JSON.stringify({ current_page: [] })));
    await searchKalshi('federal reserve', fetchFn);
    expect(fetchFn.mock.calls[0][0]).toBe('https://api.elections.kalshi.com/v1/search/series?query=federal%20reserve&page_size=10');
    await searchPolymarket('federal reserve', fetchFn);
    expect(fetchFn.mock.calls[1][0]).toBe('https://gamma-api.polymarket.com/public-search?q=federal%20reserve&limit_per_type=10&events_status=active');
  });

  it('returns [] on errors, non-OK, empty bodies and bad JSON', async () => {
    const cases: VenueFetch[] = [
      async () => { throw new Error('ECONNRESET'); },
      async () => new Response('rate limited', { status: 429 }),
      async () => new Response('', { status: 200 }),
      async () => new Response('{not json', { status: 200 }),
    ];
    for (const fetchFn of cases) {
      expect(await searchKalshi('fed', fetchFn, 0)).toEqual([]);
      expect(await searchPolymarket('fed', fetchFn, 0)).toEqual([]);
    }
    expect(await searchKalshi('  ', fixtureFetch)).toEqual([]);
  });
});

describe('findVenueMatch (recorded 2026-12-05 searches)', () => {
  it('finds the Kalshi December 25 bp contract for the Fed question, not the 0 bp one', async () => {
    expect(await findVenueMatch(fed, { fetch: fixtureFetch })).toEqual({
      venue: 'kalshi', url: 'https://kalshi.com/markets/kxfeddecision',
      title: 'Will the Federal Reserve Hike rates by 25bps at their December 2026 meeting?', yesPrice: 0.965,
      // The venue's own close time, kept for the equivalent-or-related check.
      closesAt: expect.stringMatching(/^2026-12-/), volume24hUsd: null, liquidityUsd: null,
    });
  });

  it("finds Kalshi's Dec 12 shutdown market for the OPM shutdown question", async () => {
    expect(await findVenueMatch(shutdown, { fetch: fixtureFetch })).toEqual({
      venue: 'kalshi', url: 'https://kalshi.com/markets/kxgovtshutdown',
      title: 'Will the US government be shut down on Dec 12, 2026?', yesPrice: 0.205,
      // The venue's own close time, kept for the equivalent-or-related check.
      closesAt: expect.stringMatching(/^2026-12-/), volume24hUsd: null, liquidityUsd: null,
    });
  });

  it('returns null when nothing similar is listed (First on Probex)', async () => {
    expect(await findVenueMatch(cybertruck, { fetch: fixtureFetch })).toBeNull();
    // Daily Bitcoin levels end Dec 5-10 and the quantum market is a different question.
    expect(await findVenueMatch(btc, { fetch: fixtureFetch })).toBeNull();
  });

  it('returns null, never throws, when both venues fail', async () => {
    expect(await findVenueMatch(fed, { fetch: async () => { throw new Error('offline'); }, retryDelayMs: 0 })).toBeNull();
  });

  it('reports whether every search answered, so a failed search never reads as "First on Probex"', async () => {
    expect(await checkVenues(cybertruck, { fetch: fixtureFetch })).toEqual({ match: null, complete: true });
    const kalshiDown: VenueFetch = async (url) => (url.includes('kalshi') ? new Response('', { status: 503 }) : fixtureFetch(url));
    expect(await checkVenues(cybertruck, { fetch: kalshiDown, retryDelayMs: 0 })).toEqual({ match: null, complete: false });
  });

  it('retries a search once after a reset or an empty body', async () => {
    const seen = new Set<string>();
    const flaky: VenueFetch = async (url) => {
      if (seen.has(url)) return fixtureFetch(url);
      seen.add(url);
      return url.includes('kalshi') ? new Response('', { status: 200 }) : Promise.reject(new Error('ECONNRESET'));
    };
    expect(await checkVenues(fed, { fetch: flaky, retryDelayMs: 0 })).toMatchObject({ match: { yesPrice: 0.965 }, complete: true });
  });

  it('picks the best score among markets inside the window', () => {
    const at = (title: string, closesAt: string, yesPrice = 0.5): VenueMarket => ({ venue: 'polymarket', url: `https://polymarket.com/event/${title.length}`, title, yesPrice, closesAt });
    const c = { question: 'Will the Federal Reserve raise rates by 25 basis points in December?', deadline: '2026-12-09', deadlineTime: null };
    expect(pickVenueMatch(c, [
      at('Fed raise 25 bps December?', '2027-03-01T00:00:00Z'),
      at('Fed raise 25 bps meeting?', '2026-12-10T00:00:00Z', 0.4),
      at('Fed raise rates 25 bps December?', '2026-12-10T00:00:00Z', 0.7),
    ])).toMatchObject({ title: 'Fed raise rates 25 bps December?', yesPrice: 0.7 });
    expect(pickVenueMatch(c, [])).toBeNull();
  });

  it('breaks equal scores on the close date nearest the deadline', () => {
    const day = (d: number, yesPrice: number): VenueMarket => ({
      venue: 'polymarket', url: `https://polymarket.com/event/bitcoin-above-on-december-${d}-2026`,
      title: `Will the price of Bitcoin be above $50,000 on December ${d}?`, yesPrice, closesAt: `2026-12-${String(d).padStart(2, '0')}T17:00:00Z`,
    });
    const c = { question: 'Will Bitcoin be at or above $50,000 at 00:00 UTC on December 12, 2026?', deadline: '2026-12-12', deadlineTime: '2026-12-12T00:00:00Z' };
    expect(pickVenueMatch(c, [day(5, 0.013), day(8, 0.126), day(10, 0.18)])).toMatchObject({ yesPrice: 0.18 });
  });
});

describe('venue demand fields and the search cache (independent audit, phase 10)', () => {
  const polyPayload = (market: object) => ({ events: [{ slug: 'fed-dec', closed: false, markets: [{
    question: 'Will the Fed cut rates in December 2026?', outcomes: '["Yes","No"]', outcomePrices: '["0.4","0.6"]', endDate: '2026-12-09T19:00:00Z', ...market,
  }] }] });

  it('reads Polymarket\'s 24-hour volume and liquidity, and leaves them null when absent or not numbers', () => {
    expect(parsePolymarketSearch(polyPayload({ volume24hr: 12744.6, liquidityNum: 109123.01 }))[0]).toMatchObject({ volume24hUsd: 12744.6, liquidityUsd: 109123.01 });
    expect(parsePolymarketSearch(polyPayload({ volume24hr: '12744.6', liquidity: '500' }))[0]).toMatchObject({ volume24hUsd: 12744.6, liquidityUsd: 500 });
    expect(parsePolymarketSearch(polyPayload({}))[0]).toMatchObject({ volume24hUsd: null, liquidityUsd: null });
    expect(parsePolymarketSearch(polyPayload({ volume24hr: -5, liquidityNum: 'n/a' }))[0]).toMatchObject({ volume24hUsd: null, liquidityUsd: null });
  });

  it('Kalshi demand stays unknown: its field names were not confirmed against a live response', () => {
    const [m] = parseKalshiSearch({ current_page: [{ series_ticker: 'KXFED', event_title: 'Fed', markets: [{ title: 'Cut in December?', close_ts: '2026-12-09T19:00:00Z', volume_24h: 900 }] }] });
    expect(m).toMatchObject({ volume24hUsd: null, liquidityUsd: null });
  });

  it('the match carries the demand numbers through', () => {
    const markets = parsePolymarketSearch(polyPayload({ volume24hr: 5000, liquidityNum: 20000 }));
    const match = pickVenueMatch({ question: 'Will the Fed cut rates in December 2026?', deadline: '2026-12-09', deadlineTime: null }, markets);
    expect(match).toMatchObject({ volume24hUsd: 5000, liquidityUsd: 20000 });
  });

  it('with the cache on, the same search URL is fetched once within its lifetime; failures are not cached', async () => {
    const fetchFn = vi.fn<VenueFetch>(async () => new Response(JSON.stringify(polyPayload({ volume24hr: 1 })), { status: 200 }));
    const cache = new Map();
    const c = { ...markets[0], question: 'Will the Fed cut rates in December 2026?', deadline: '2026-12-09', deadlineTime: null };
    await checkVenues(c, { fetch: fetchFn, retryDelayMs: 0, cache, now: () => 0 });
    const first = fetchFn.mock.calls.length;
    await checkVenues(c, { fetch: fetchFn, retryDelayMs: 0, cache, now: () => 60_000 });
    expect(fetchFn.mock.calls.length).toBe(first);
    await checkVenues(c, { fetch: fetchFn, retryDelayMs: 0, cache, now: () => 16 * 60_000 });
    expect(fetchFn.mock.calls.length).toBe(first * 2);
    const failing = vi.fn<VenueFetch>(async () => new Response('', { status: 503 }));
    const cache2 = new Map();
    await checkVenues(c, { fetch: failing, retryDelayMs: 0, cache: cache2, now: () => 0 });
    expect(cache2.size).toBe(0);
  });
});
