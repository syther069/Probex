import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import { privateKeyToAccount } from 'viem/accounts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** What the public sees of a listing, and how a wallet asks for it. Mainnet is live here; the real one is in prelaunch. */
const net = vi.hoisted(() => ({ status: 'live' as 'live' | 'prelaunch' }));
vi.mock('@/lib/networks', async (original) => {
  const real = await original<typeof import('@/lib/networks')>();
  const mainnet = () => ({ ...real.NETWORKS.mainnet, status: net.status, markets: { ...real.NETWORKS.mainnet.markets, factory: '0x00000000000000000000000000000000000000f3' } });
  return {
    ...real,
    NETWORKS: { testnet: real.NETWORKS.testnet, get mainnet() { return mainnet(); } },
    getNetwork: (id: 'testnet' | 'mainnet') => (id === 'mainnet' ? mainnet() : real.NETWORKS.testnet),
  };
});
type Query = { network?: string; text: string; values: unknown[] };
const db = vi.hoisted(() => ({ queries: [] as Query[], answer: (() => []) as (q: Query) => unknown[] | Promise<unknown[]> }));
vi.mock('@/lib/db', () => ({
  getSql: (network?: string) => async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const q = { network, text: strings.join('?').replace(/\s+/g, ' '), values };
    db.queries.push(q);
    return db.answer(q);
  },
}));
const rpc = vi.hoisted(() => ({ verifyMessage: vi.fn() }));
vi.mock('@/lib/router-trades', async (original) => ({ ...await original<object>(), networkClient: () => rpc }));
const cookie = vi.hoisted(() => ({ network: 'mainnet' }));
vi.mock('react', async (original) => ({ ...await original<object>(), cache: <T,>(fn: T) => fn }));
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => ({ value: cookie.network }) }) }));
vi.mock('next/navigation', () => ({
  notFound: () => { throw new Error('NOT_FOUND'); },
  useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => '/', useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/app/market/[id]/MarketDetailClient', () => ({ default: () => <p>THE NORMAL MARKET PAGE</p> }));
vi.mock('@/app/markets/MarketsClient', () => ({ default: ({ listings }: { listings?: React.ReactNode }) => <main>MARKET LIST {listings}</main> }));
vi.mock('@/components/markets/AskToOpen', () => ({ default: () => <button>Ask to open</button> }));

import MarketPage, { generateMetadata } from '@/app/market/[id]/page';
import MarketsPage from '@/app/markets/page';
import { POST as ask } from '@/app/api/listings/ask/route';
import { askMessage } from '@/lib/listing-ask';
import { buildListing } from '@/lib/market-listings';

const NOW = new Date('2026-12-28T00:00:00Z');
const built = buildListing('33333333-3333-4333-8333-333333333333', {
  kind: 'event', category: 'POLITICS', question: 'Will OPM report that federal offices are closed?', rule: 'YES if the OPM page says the offices are closed. NO otherwise.',
  ifUnclear: 'NO', sourceName: 'OPM', sourceUrl: 'https://www.opm.gov/status', closeTime: '2027-01-05T15:00:00.000Z', sourceChecked: true,
}, NOW);
if (!built.ok) throw new Error(built.reasons.join());
const l = built.listing;
const stored = (over: object = {}) => ({
  id: l.id, chain_id: '5042', market_id: l.marketId, status: 'listed', kind: l.kind, category: l.category, question: l.question, rule: l.rule, if_unclear: l.ifUnclear, source_name: l.sourceName,
  source_url: l.sourceUrl, symbol: null, threshold: null, close_time: String(l.closeTime), source_checked: true, params: l.params, fingerprint: l.fingerprint, created_at: NOW.toISOString(), opened_at: null, ...over,
});
const market = {
  chain_id: '5042', market_id: l.marketId, market_address: `0x${'1'.repeat(40)}`, amm_address: `0x${'2'.repeat(40)}`, protocol_version: 2, metadata_schema_version: 1, category_id: 3, category_version: 1,
  oracle_policy_id: 2, oracle_policy_version: 1, fee_version: 1, outcome: null, oracle_request_key: null, resolution_requested_at: null, closed_early_at: null, updated_at: NOW.toISOString(), liveness: '86400',
  void_after: '2000187200', close_time: String(l.closeTime), trading_cutoff: '3600', market_state: 'OPEN', oracle_state: 'NONE', collateral_liability: '10000000', updated_block: '9', created_block: '1',
};
let listings: object[];
let markets: object[];
const listingQueries = () => db.queries.filter((q) => /market_listings|listing_requests/.test(q.text));
const page = async (id: string = l.marketId) => renderToStaticMarkup(await MarketPage({ params: Promise.resolve({ id }) }) as ReactElement);
const list = async () => renderToStaticMarkup(await MarketsPage() as ReactElement);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  for (const [k, v] of Object.entries({ NEXT_PUBLIC_ARC_NETWORK: 'testnet', NEXT_PUBLIC_NETWORK_SWITCH: 'true', ENABLE_MAINNET_LISTINGS: 'true', ARCSIGNAL_V2_DISPUTE_BOND_USDC: '50' })) vi.stubEnv(k, v);
  net.status = 'live';
  cookie.network = 'mainnet';
  listings = [stored()];
  markets = [];
  db.queries = [];
  db.answer = ({ text }) => (text.includes('from market_listings') ? listings : text.includes('from markets_v2') ? markets
    : text.includes('from markets_index') && markets.length ? [{ market_id: l.marketId, question: l.question, category: 'POLITICS', analysis_json: {} }] : []);
  rpc.verifyMessage.mockReset().mockResolvedValue(false);
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

describe('the Markets page in mainnet mode', () => {
  it('shows listings as not open yet, with no price, pool or volume', async () => {
    const html = await list();
    expect(html).toContain('Not open for trading yet');
    expect(html).toContain(l.question);
    expect(html).toContain(`/market/${l.marketId}?network=mainnet`);
    expect(html).not.toMatch(/%|¢|volume|liquidity|USDC/i);
    expect(listingQueries().every((q) => q.network === 'mainnet')).toBe(true);
    // Only what can still be opened: at least 24 hours before the close.
    expect(listingQueries()[0].values).toContain(NOW.getTime() / 1000 + 86_400);
  });

  it('says when the listings could not be read, and still shows the markets', async () => {
    const { answer } = db;
    db.answer = (q) => { if (q.text.includes('market_listings')) throw new Error('relation "secret" does not exist'); return answer(q); };
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const html = await list();
    log.mockRestore();
    expect(html).toContain('MARKET LIST');
    expect(html).toContain('could not be read');
    expect(html).not.toContain('secret');
  });

  it('reads no listing on testnet, in prelaunch, or while listings are switched off', async () => {
    cookie.network = 'testnet';
    expect(await list()).not.toContain('Not open for trading yet');
    cookie.network = 'mainnet';
    vi.stubEnv('ENABLE_MAINNET_LISTINGS', '');
    expect(await list()).not.toContain('Not open for trading yet');
    await expect(page()).rejects.toThrow('NOT_FOUND');
    vi.stubEnv('ENABLE_MAINNET_LISTINGS', 'true');
    net.status = 'prelaunch';
    expect(await MarketsPage()).toBeNull();
    expect(await MarketPage({ params: Promise.resolve({ id: l.marketId }) })).toBeNull();
    expect(listingQueries()).toEqual([]);
  });
});

describe('the page of a listing', () => {
  it('shows the full terms and the fingerprint, and no price, pool, volume or forecast', async () => {
    const html = await page();
    for (const part of ['Not open for trading yet', 'Ask to open', l.rule, l.sourceUrl, '24 hours', l.fingerprint, String(l.params.termsHash), '50 USDC', 'Trading can be closed early']) expect(html).toContain(part);
    expect(html).not.toMatch(/%|¢|volume|AI forecast|\d+ (?:people|wallets|requests)/i);
    expect(await generateMetadata({ params: Promise.resolve({ id: l.marketId }) })).toMatchObject({ title: `${l.question} | Probex`, robots: { index: false } });
    expect(listingQueries().some((q) => q.text.includes('listing_requests'))).toBe(false);
  });

  it('can be reached with the id in capitals, and is not found when there is no such listing or it was withdrawn', async () => {
    expect(await page(`0x${l.marketId.slice(2).toUpperCase()}`)).toContain(l.question);
    listings = [stored({ status: 'withdrawn' })];
    await expect(page()).rejects.toThrow('NOT_FOUND');
    listings = [];
    await expect(page()).rejects.toThrow('NOT_FOUND');
  });

  it('no longer offers to ask when it closes in under 24 hours', async () => {
    vi.setSystemTime(new Date('2027-01-05T00:00:00Z'));
    const html = await page();
    expect(html).toContain('can no longer be opened');
    expect(html).not.toContain('Ask to open');
  });

  it('becomes the normal market page at the same address once the market is known', async () => {
    listings = [stored({ status: 'opened', opened_at: NOW.toISOString() })];
    const between = await page();
    expect(between).toContain('was opened on Arc');
    expect(between).not.toContain('Ask to open');
    db.queries = [];
    markets = [market];
    expect(await page()).toContain('THE NORMAL MARKET PAGE');
    expect(listingQueries()).toEqual([]);
  });

  it('shows an AI forecast only when a stored one exists', async () => {
    const { answer } = db;
    const signal = (probability: number) => ({ analysis: { probability, marketId: l.marketId, agentId: 'a' }, analysis_hash: 'h', status: 'pending', final_result: null, resolved_at: null });
    db.answer = (q) => (q.text.includes('from ai_signals') ? [signal(0.6), signal(0.7)] : answer(q));
    const html = await page();
    expect(html).toContain('AI forecast');
    expect(html).toContain('65% YES');
    expect(html).toContain('2 forecasts');
  });
});

describe('asking for a listing to be opened', () => {
  const wallet = privateKeyToAccount(`0x${'55'.repeat(32)}`); // synthetic
  let visitor = 0;
  const send = async (over: Record<string, unknown> = {}, ip = `10.0.0.${++visitor}`) => {
    const at = NOW.toISOString();
    const body = { marketId: l.marketId, address: wallet.address, at, signature: await wallet.signMessage({ message: askMessage(l, wallet.address, at) }), ...over };
    const res = await ask(new Request('https://x.test/api/listings/ask?network=mainnet', { method: 'POST', headers: { 'x-real-ip': ip }, body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  };
  const answerRequest = (row: object) => { const { answer } = db; db.answer = (q) => (q.text.includes('insert into listing_requests') ? [row] : answer(q)); };
  const inserts = () => db.queries.filter((q) => q.text.includes('insert into listing_requests'));

  it('stores the wallet once, in lower case, and never says how many asked', async () => {
    answerRequest({ saved: true, already: false });
    expect(await send()).toEqual({ status: 200, body: { asked: true } });
    expect(inserts()[0]).toMatchObject({ network: 'mainnet' });
    expect(inserts()[0].values.slice(0, 2)).toEqual([l.marketId, wallet.address.toLowerCase()]);
    expect(inserts()[0].text).toContain('on conflict (market_id, wallet) do nothing');
    answerRequest({ saved: false, already: true });
    expect(await send()).toEqual({ status: 200, body: { asked: true } });
    // Nothing went to Arc: an ordinary wallet's signature is checked here.
    expect(rpc.verifyMessage).not.toHaveBeenCalled();
  });

  it('refuses a signature of another wallet, listing or time, and an old one', async () => {
    const other = privateKeyToAccount(`0x${'66'.repeat(32)}`);
    expect((await send({ address: other.address })).status).toBe(401);
    expect((await send({ at: new Date(NOW.getTime() - 60_000).toISOString() })).status).toBe(401);
    listings = [stored({ question: 'Will something else happen?' })];
    expect((await send()).status).toBe(401);
    listings = [stored()];
    vi.setSystemTime(new Date(NOW.getTime() + 11 * 60_000));
    expect((await send()).status).toBe(400);
    expect(inserts()).toEqual([]);
  });

  it('accepts a contract wallet that Arc confirms', async () => {
    rpc.verifyMessage.mockResolvedValue(true);
    answerRequest({ saved: true, already: false });
    expect((await send({ signature: `0x${'ab'.repeat(130)}` })).status).toBe(200);
  });

  it('refuses a listing that is gone, opened, withdrawn or too late, and a body that is wrong', async () => {
    for (const rows of [[], [stored({ status: 'opened' })], [stored({ status: 'withdrawn' })], [stored({ close_time: String(NOW.getTime() / 1000 + 86_000) })]]) {
      listings = rows;
      expect((await send()).status).toBe(404);
    }
    listings = [stored()];
    for (const bad of [{ marketId: 'x' }, { address: '0x1' }, { signature: 'x' }, { signature: `0x${'a'.repeat(20_000)}` }, { at: 7 }]) expect((await send(bad)).status).toBe(400);
    expect(inserts()).toEqual([]);
  });

  it('is limited per visitor, and by the database for everyone, without saying how many there are', async () => {
    answerRequest({ saved: false, already: false });
    const full = await send();
    expect(full.status).toBe(429);
    expect(JSON.stringify(full.body)).not.toMatch(/\d/);
    db.queries = [];
    const codes: number[] = [];
    for (let i = 0; i < 12; i += 1) codes.push((await send({ marketId: 'x' }, '10.9.9.9')).status);
    expect(codes.slice(0, 10).every((c) => c === 400)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429]);
    expect(db.queries).toEqual([]);
  });

  it('is closed in prelaunch, on testnet and while listings are off: nothing is read', async () => {
    net.status = 'prelaunch';
    expect((await send()).status).toBe(404);
    net.status = 'live';
    vi.stubEnv('ENABLE_MAINNET_LISTINGS', '');
    expect((await send()).status).toBe(404);
    vi.stubEnv('ENABLE_MAINNET_LISTINGS', 'true');
    const res = await ask(new Request('https://x.test/api/listings/ask', { method: 'POST', body: '{}' }));
    expect(res.status).toBe(404);
    expect(db.queries).toEqual([]);
  });
});
