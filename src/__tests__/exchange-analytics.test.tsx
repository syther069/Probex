import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ExchangeAnalyticsView from '@/components/exchange/ExchangeAnalyticsView';
import { aiRecordOf, buildExchangeAnalytics } from '@/lib/exchange/analytics';
import { BadAnswer, readAnalytics, readMarket } from '@/lib/exchange/types';
import { analyticsJson, emptyAnalytics, MARKET, marketJson } from './fixtures/exchange';
import { closed } from './fixtures/closed';

const START = 1_800_000_000; const CLOSE = START + 90_000; const DAY = 86_400;
const TX = `0x${'ab'.repeat(32)}`;
const at = (outcome: string, when: number) => ({ outcome, at: when, tx: TX });
/** YES in the last match at 40 cents, so the market was wrong when YES wins. */
const settled = (outcome: string, settlement: object = {}, market: object = {}, over: object = {}) => analyticsJson({
  markets: [{ ...marketJson(), status: 'final', outcome, trading: false, locked: '0', volume: '4000000', lastMatch: { yesCents: 40, at: START }, now: CLOSE + 2 * DAY, ...market }],
  settlements: [{ market: MARKET, proposed: at(outcome, CLOSE + 100), disputed: null, result: at(outcome, CLOSE + DAY + 200), ...settlement }], now: CLOSE + 2 * DAY, ...over,
});
const build = (json: Record<string, unknown>) => buildExchangeAnalytics(readAnalytics(json));
const html = (json: Record<string, unknown>, explorer: string | null = 'https://explorer.test') =>
  renderToStaticMarkup(<ExchangeAnalyticsView data={build(json)} networkName="Arc" explorer={explorer} test={false} />);
/** Everything, tooltips included. */
const all = (json: Record<string, unknown>) => html(json).replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
const TOOLTIP = /<button type="button" aria-describedby[\s\S]*?<\/button><span role="tooltip"[^>]*>[\s\S]*?<\/span>/g;
const words = (json: Record<string, unknown>) => html(json).replace(TOOLTIP, ' ').replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

describe('the answer of the server', () => {
  it('is taken strictly', () => {
    expect(readAnalytics(analyticsJson())).toMatchObject({ trading: { volume: 4_000_000n, matches: 1 }, money: { held: 4_024_000n } });
    expect(readAnalytics(analyticsJson({ trading: null, money: null, settlements: null }))).toMatchObject({ trading: null, money: null, settlements: null });
    for (const change of [{ trading: undefined }, { money: { held: '1' } }, { settlements: [{ market: 'x' }] }, { now: 'today' }, { settlements: [{ market: MARKET, proposed: at('maybe', 1), disputed: null, result: null }] }]) {
      expect(() => readAnalytics(analyticsJson(change)), JSON.stringify(change)).toThrow(BadAnswer);
    }
  });
});

describe('the numbers', () => {
  it('fill the days without matches, in UTC, for 30 days at most', () => {
    const first = START - START % DAY;
    const day = (n: number, matches = 1) => ({ day: first + n * DAY, volume: '1000000', matches });
    const byDay = (days: object[], now: number) => build(analyticsJson({ trading: { ...analyticsJson().trading as object, days }, now })).analytics.trading!.byDay!;
    expect(byDay([day(0), day(2)], first + 3 * DAY + 5).map((d) => [d.day, d.usdc, d.trades])).toEqual([['2027-01-15', 1, 1], ['2027-01-16', 0, 0], ['2027-01-17', 1, 1], ['2027-01-18', 0, 0]]);
    expect(byDay([day(0), day(50)], first + 50 * DAY)).toHaveLength(30);
    expect(byDay([], first)).toEqual([]);
  });
  it('count a market without a match as ended, never as waiting for a result', () => {
    const market = (over: object) => ({ ...marketJson(), ...over });
    const of = (over: object, now: number) => build(analyticsJson({ markets: [market({ ...over, now })], now, settlements: [] })).analytics.markets;
    expect(of({ status: 'new' }, START)).toMatchObject({ open: 1, waiting: 0, unused: 0 });
    expect(of({ status: 'new', trading: false }, CLOSE)).toMatchObject({ open: 0, waiting: 0, unused: 1 });
    expect(of({ status: 'open', trading: false }, CLOSE)).toMatchObject({ waiting: 1, unused: 0 });
    // A pause does not end the trading time.
    expect(of({ status: 'open', trading: false, paused: true }, START)).toMatchObject({ open: 1 });
    expect(words(analyticsJson({ markets: [market({ status: 'new', trading: false, now: CLOSE })], now: CLOSE }))).toContain('1 market so far. 1 ended without a trade.');
  });
  it('compare the last match with the result, and leave cancelled markets out', () => {
    expect(build(settled('yes')).analytics.record.market).toEqual({ right: 0, total: 1 });
    expect(build(settled('no')).analytics.record.market).toEqual({ right: 1, total: 1 });
    expect(build(settled('cancelled')).analytics.record).toMatchObject({ market: { right: 0, total: 0 }, results: 0 });
    expect(build(settled('yes', {}, { volume: null, lastMatch: null })).analytics.record.market).toBeNull();
  });
  it('judge the AI by the rule of testnet: the median of each agent’s last forecast before trading ended', () => {
    const id = MARKET; const iso = (s: number) => new Date(s * 1000).toISOString(); const ends = START + 86_400;
    const row = (agentId: string, probability: number, when: number, marketId = id) => ({ marketId, agentId, probability, confidence: 0.6, modelProvider: 'xAI', at: iso(when) });
    const three = [row('a', 0.3, START), row('a', 0.7, START + 9), row('b', 0.8, START), row('c', 0.2, START), row('c', 0.9, ends), row('d', 0.9, START, `0x${'9'.repeat(64)}`)];
    const of = (outcome: string, forecasts: Parameters<typeof buildExchangeAnalytics>[1]) => buildExchangeAnalytics(readAnalytics(settled(outcome)), forecasts).analytics;
    expect(of('yes', three).results[0].ai).toEqual({ yes: 0.7, agents: 3, right: true });
    expect(of('no', three).record.ai).toEqual({ right: 0, total: 1 });
    expect(of('cancelled', three).record.ai).toEqual({ right: 0, total: 0 });
    // The one line of the list and of the market page is the same count.
    const final = readMarket({ ...marketJson(), status: 'final', outcome: 'no', trading: false });
    expect(aiRecordOf([final, readMarket(marketJson())], three)).toEqual({ right: 0, total: 1 });
    // One agent is no forecast, none is none, and what could not be read is not known.
    expect(of('yes', [row('a', 0.7, START)]).results[0].ai).toBeNull();
    expect(of('yes', []).record.ai).toEqual({ right: 0, total: 0 });
    expect(of('yes', null).record.ai).toBeNull();
  });
  it('see one missing unit', () => {
    const money = { held: '4023999', owed: '4024000', locked: '4000000', bonds: '0', kept: '0', fees: '24000' };
    expect(build(analyticsJson({ money })).held).toMatchObject({ missing: 1n });
    expect(words(analyticsJson({ money }))).toContain('It holds 0.000001 USDC less than it owes');
    expect(html(analyticsJson({ money }))).toContain('text-danger');
    expect(html(analyticsJson())).not.toContain('text-danger');
  });
});

describe('the page', () => {
  it('shows what was traded, taken and held', () => {
    const shown = words(analyticsJson());
    for (const part of ['1 market so far. 1 is open.', 'Traded $4.00 USDC 1 match by 2 wallets', 'Fees taken $0.02 USDC', 'Held for payouts $4.02 USDC Covers all $4.02 owed: $4.00 in markets and $0.02 in fees', 'Disputed results None yet',
      'Most traded markets', 'Traded Matches Wallets', 'All trades were on Jan 15.', 'Closes next', 'Read from Arc at']) expect(shown).toContain(part);
    expect(shown).not.toContain('test USDC');
  });
  it('says who was right with the forecasts that were made, "No reading" for X, and never a made-up number', () => {
    const iso = new Date(START * 1000).toISOString(); const row = (agentId: string, probability: number) => ({ marketId: MARKET, agentId, probability, confidence: 0.6, modelProvider: 'xAI', at: iso });
    const show = (forecasts: Parameters<typeof buildExchangeAnalytics>[1]) => renderToStaticMarkup(<ExchangeAnalyticsView data={buildExchangeAnalytics(readAnalytics(settled('yes')), forecasts)} networkName="Arc" explorer={null} test={false} />).replace(TOOLTIP, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    const said = show([row('a', 0.7), row('b', 0.8), row('c', 0.2)]);
    expect(said).toMatch(/The AI The middle of the AI forecasts 1 of 1 right/); expect(said).toMatch(/The market The price after the last trade 0 of 1 right/);
    expect(said).toMatch(/70% right 3 agents/); expect(said).toMatch(/What posts on X expected No readings yet/); expect(said).toContain('No reading');
    expect(show([])).toMatch(/The middle of the AI forecasts No readings yet/); expect(show([])).toContain('No forecast');
    expect(show(null)).toMatch(/The middle of the AI forecasts Unknown just now/);
  });
  it('compares X, the market and the AI as testnet does, and speaks of no starting money, no pool and nothing to claim', () => {
    for (const json of [analyticsJson(), emptyAnalytics(), settled('yes'), settled('cancelled', { proposed: null }), analyticsJson({ trading: null, money: null, settlements: null })]) {
      expect(all(json)).not.toMatch(/starting (money|liquidity)|claim|swap|pool/i);
    }
    expect(html(settled('yes')).match(/<h2[^>]*>(.*?)<\/h2>/g)!.map((h) => h.replace(/<[^>]+>/g, ''))).toEqual(['Summary', 'Who was right?', 'How each market was settled', 'Open markets', 'Trading']);
  });
  it('is finished before the first market and the first match: words, no zeros that say something wrong', () => {
    const shown = words(emptyAnalytics());
    for (const part of ['No markets yet.', 'Traded Nothing yet', 'Fees taken None yet', 'Held for payouts Nothing yet', 'Disputed results None yet The first final result shows here', 'No market is open right now.', 'Nobody has traded yet.', 'No market has a final result yet']) expect(shown).toContain(part);
    expect(shown).not.toMatch(/\$0\.00|0 of 0|NaN|Unknown/);
  });
  it('says "unknown" while the history is not read, and still shows the money', () => {
    const shown = words(settled('yes', {}, { volume: null, lastMatch: null }, { trading: null, settlements: null }));
    expect(shown).toContain('Traded Unknown');
    expect(shown).toContain('Fees taken Unknown');
    expect(shown).toContain('Disputed results Unknown');
    expect(shown).toContain('Covers all $4.02 owed');
    // Nobody may read that a result was not disputed when that is not known.
    expect(shown).not.toContain('Nobody disputed it');
    expect(shown).not.toMatch(/No trades yet|Nobody has traded|None yet/);
    expect(words(analyticsJson({ money: null }))).toContain('Held for payouts Unknown');
  });
  it('shows how a result came about', () => {
    const plain = words(settled('no'));
    for (const part of ['Proposed Sat, Jan 16', 'Nobody disputed it', 'Disputed results 0 of 1', 'Result proposed', 'Result final']) expect(plain).toContain(part);
    const changed = words(settled('no', { proposed: at('yes', CLOSE + 100), disputed: { at: CLOSE + 200, tx: TX } }));
    expect(changed).toContain('It was disputed, and the ruling changed it from YES to NO');
    expect(changed).toContain('Disputed results 1 of 1');
    expect(words(settled('no', { disputed: { at: CLOSE + 200, tx: TX } }))).toContain('It was disputed, and the ruling kept it');
    expect(words(settled('cancelled', { proposed: null }))).toContain('Nobody proposed a result in time');
    expect(html(settled('no'), null)).not.toContain('/tx/');
  });
  it('counts a market that is not on the site any more in the totals, and says so', () => {
    const json = analyticsJson({ trading: { ...analyticsJson().trading as object, markets: [], otherMarkets: 1 } });
    expect(words(json)).toContain('1 market is not on this site any more. Its trades count in the totals.');
  });
});

describe('the route of the page', () => {
  beforeEach(() => { vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet'); vi.stubEnv('NEXT_PUBLIC_NETWORK_SWITCH', 'true'); });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); vi.doUnmock('@/lib/request-network'); vi.doUnmock('@/lib/analytics-store'); vi.doUnmock('@/lib/networks'); });
  const page = async (network: string, open: boolean) => {
    vi.stubEnv('NODE_ENV', open ? 'development' : 'production'); vi.stubEnv('NEXT_PUBLIC_EXCHANGE_LOCAL', 'true'); vi.stubEnv('EXCHANGE_LOCAL_URL', 'http://127.0.0.1:8797');
    const fetched = vi.fn<(url: string) => Promise<Response>>(async () => Response.json(analyticsJson())); vi.stubGlobal('fetch', fetched);
    const stored = vi.fn(async () => { throw new Error('no database in this test'); });
    vi.resetModules();
    if (!open) vi.doMock('@/lib/networks', closed);
    vi.doMock('@/lib/request-network', () => ({ getRequestNetwork: async () => network }));
    vi.doMock('@/lib/analytics-store', () => ({ getAnalytics: stored }));
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const route = await import('@/app/analytics/page');
    const node = await route.default();
    const meta = await route.generateMetadata();
    quiet.mockRestore();
    return { node, meta, fetched, stored };
  };
  it('has nothing and asks nobody while mainnet is closed', async () => {
    const { node, fetched, stored } = await page('mainnet', false);
    expect(node).toBeNull();
    expect(fetched).not.toHaveBeenCalled(); expect(stored).not.toHaveBeenCalled();
  });
  it('asks the exchange on mainnet and never on testnet', async () => {
    const mainnet = await page('mainnet', true);
    expect(mainnet.fetched.mock.calls.map(([url]) => url)).toEqual(['http://127.0.0.1:8797/v1/analytics']);
    expect(mainnet.stored).not.toHaveBeenCalled();
    expect(renderToStaticMarkup(mainnet.node!)).toContain('Who was right?');
    expect(JSON.stringify(mainnet.meta)).toContain('who was right');
    const testnet = await page('testnet', true);
    expect(testnet.fetched).not.toHaveBeenCalled(); expect(testnet.node).not.toBeNull();
    expect(JSON.stringify(testnet.meta)).toContain('who was right (X, the market or the AI)');
  });
});
