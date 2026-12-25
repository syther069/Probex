import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The settlement page as the owner sees it: what each closed market's sources say, and its one next step. */
const h = vi.hoisted(() => ({ session: vi.fn(), queue: vi.fn(), live: vi.fn(), suggest: vi.fn(), actions: vi.fn(), siteTime: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {} }) }));
vi.mock('@/lib/admin/guard', () => ({ requireAdminSession: h.session }));
vi.mock('@/lib/admin/chain-actions', () => ({ readLiveStates: h.live }));
vi.mock('@/lib/admin/site-refresh', () => ({ siteDataTime: h.siteTime }));
vi.mock('@/lib/admin/suggested-result', () => ({ suggestResult: h.suggest }));
vi.mock('@/lib/admin/settlement-queue', async (original) => ({ ...(await original<object>()), listSettlementQueue: h.queue }));
vi.mock('@/lib/admin/action-store', () => ({ actionTablesReady: async () => true, sqlActionStore: () => ({ recent: h.actions }) }));

import SettlementPage from '@/app/probex-console-internal/settlement/page';
import Until from '@/app/probex-console-internal/settlement/Until';
import type { SettlementRow } from '@/lib/admin/settlement-queue';
import { streamedHtml } from './helpers/server-tree';

const NOW = Date.parse('2026-12-25T10:00:00Z') / 1000;
const HOUR = 3_600;
const row = (n: number, over: Partial<SettlementRow> = {}): SettlementRow => ({
  marketId: `0x${String(n).repeat(64)}`, marketAddress: `0x${String(n).repeat(40)}`, question: `Question ${n}?`, state: 'CLOSED', oracleState: 'NONE', closeTime: NOW - HOUR,
  voidAfter: NOW + 57 * HOUR, liveness: 2 * HOUR, intentId: 'i', kind: 'price', sourceName: 'CoinGecko', sourceUrl: 'https://www.coingecko.com/en/coins/bitcoin', rule: `Rule ${n}`,
  priceMarket: true, disputeEndsAt: null, proposed: null, ...over,
});
const event = (n: number, over: Partial<SettlementRow> = {}) => row(n, { kind: 'event', priceMarket: false, sourceName: 'The Agency', sourceUrl: 'https://agency.gov/', liveness: 24 * HOUR, voidAfter: NOW + 240 * HOUR, ...over });
const yes = { answer: 'YES', via: 'price', reason: 'CoinGecko and Coinbase agree.', lines: [{ label: 'CoinGecko at close', text: '$47,005.33', url: 'https://www.coingecko.com/en/coins/bitcoin' }], readAt: '2026-12-25T10:00:00.000Z' };
const open = { answer: null, via: null, reason: 'Read the source and choose.', lines: [], readAt: '2026-12-25T10:00:00.000Z' };

const page = async (rows: SettlementRow[]) => {
  h.queue.mockResolvedValue(rows);
  return streamedHtml(await SettlementPage({ searchParams: Promise.resolve({ net: 'testnet' }) }));
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW * 1000, toFake: ['Date'] });
  for (const [k, v] of Object.entries({ NEXT_PUBLIC_ARC_NETWORK: 'testnet', DATABASE_URL: 'postgres://testnet.example/db', DATABASE_URL_TESTNET: '', ENABLE_X_INTENTS_SETTLE: 'true' })) vi.stubEnv(k, v);
  h.session.mockReset().mockResolvedValue({ config: { slug: 'console' } });
  h.live.mockReset().mockResolvedValue(new Map());
  h.suggest.mockReset().mockResolvedValue(yes);
  h.actions.mockReset().mockResolvedValue([]);
  h.siteTime.mockReset().mockResolvedValue(NOW - 3 * HOUR);
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

describe('the actual result beside a closed market', () => {
  it('shows the result, what it is based on with a link, and when it was read', async () => {
    const html = await page([row(1)]);
    expect(html).toMatch(/Actual result<\/span><span[^>]*>YES<\/span>/);
    expect(html).toContain('CoinGecko at close: </dt><dd class="inline text-ink">$47,005.33');
    expect(html).toContain('CoinGecko and Coinbase agree. Read 2026-12-25 10:00 UTC.');
    expect(h.suggest).toHaveBeenCalledWith(expect.objectContaining({ marketId: row(1).marketId }), NOW);
  });
  it('says "Cannot tell" with the rule and the source link when nothing was verified', async () => {
    h.suggest.mockResolvedValue(open);
    const html = await page([event(1)]);
    expect(html).toMatch(/Actual result<\/span><span[^>]*>Cannot tell<\/span>/);
    expect(html).toContain('Read the source and choose.');
    expect(html).toContain('Rule 1');
    expect(html).toContain('href="https://agency.gov/"');
  });
  it('asks no source about an open market', async () => {
    const html = await page([row(1, { state: 'OPEN', closeTime: NOW + HOUR })]);
    expect(html).not.toContain('Actual result');
    expect(h.suggest).not.toHaveBeenCalled();
  });
  it('compares a proposed result with the source, and calls it wrong only against a verified answer', async () => {
    const proposed = (choice: 'YES' | 'NO') => row(1, { oracleState: 'PROPOSED', proposed: choice, disputeEndsAt: NOW + HOUR });
    expect(await page([proposed('YES')])).toContain('The proposed result matches the source.');
    expect(await page([proposed('NO')])).toMatch(/role="alert"[^>]*>The source says YES, but NO was proposed\. Dispute it/);
    h.suggest.mockResolvedValue(open);
    const html = await page([proposed('NO')]);
    expect(html).toContain('Compare the proposed result with the source yourself');
    expect(html).not.toContain('role="alert"');
  });
});

describe('what the owner does next', () => {
  it('puts what needs a click first, with the time left', async () => {
    const html = await page([row(1, { state: 'OPEN', closeTime: NOW + 2 * HOUR }), row(2, { oracleState: 'PROPOSED', proposed: 'YES', disputeEndsAt: NOW + 90 * 60 }), row(3)]);
    expect(html.indexOf('Needs you now (1)')).toBeGreaterThan(0);
    expect(html.indexOf('Question 3?')).toBeLessThan(html.indexOf('Question 2?'));
    expect(html.indexOf('Question 2?')).toBeLessThan(html.indexOf('Question 1?'));
    expect(html).toMatch(/Propose before <time[^>]*>in 7h 0m<\/time> \(2026-12-25 17:00 UTC\)/);
    expect(html).toMatch(/Can be finalized <time[^>]*>in 1h 30m<\/time>/);
  });
  it('offers a verified result in one click, for the request and the proposal together', async () => {
    expect(await page([row(1)])).toMatch(/<button[^>]*>Request and propose YES<\/button>/);
    expect(await page([row(1, { oracleState: 'REQUESTED' })])).toMatch(/<button[^>]*>Propose YES<\/button>/);
    h.suggest.mockResolvedValue({ ...yes, answer: 'NO', via: 'source' });
    expect(await page([event(1)])).toMatch(/<button[^>]*>Request and propose NO<\/button>/);
  });
  it('never selects a result that was not verified: the owner chooses, with the source already filled in', async () => {
    h.suggest.mockResolvedValue(open);
    const html = await page([event(1)]);
    expect(html).toContain('<option value="" selected="">Choose</option>');
    expect(html).toContain('value="https://agency.gov/"');
    expect(html).not.toMatch(/propose (YES|NO)</);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Request and propose<\/button>/);
  });
  it('says how long a result takes to be final: 2 hours for a price, 24 hours for an event', async () => {
    expect(await page([row(1)])).toMatch(/Final 2 hours after you propose, so at the earliest <time[^>]*>in 2h 0m<\/time>/);
    expect(await page([event(1)])).toMatch(/Final 24 hours after you propose, so at the earliest <time[^>]*>in 1d 0h<\/time>/);
  });
  it('shows the results but no working button while settlement is switched off', async () => {
    vi.stubEnv('ENABLE_X_INTENTS_SETTLE', '');
    const html = await page([row(1), row(2, { oracleState: 'PROPOSED', proposed: 'YES', disputeEndsAt: NOW - 1 }), row(3, { voidAfter: NOW })]);
    expect(html).toContain('ENABLE_X_INTENTS_SETTLE is not true');
    expect(html).toMatch(/Actual result<\/span><span[^>]*>YES/);
    for (const label of ['Request and propose YES', 'Finalize result', 'Void and refund both sides']) expect(html).toMatch(new RegExp(`<button[^>]*disabled=""[^>]*>${label}</button>`));
  });
  it('offers no result for a market that is past its deadline: the contract would refuse it', async () => {
    const html = await page([row(1, { voidAfter: NOW + 24 * HOUR })]);
    expect(html).toContain('Too late for a result');
    expect(html).toMatch(/Can be voided <time[^>]*>in 1d 0h<\/time>/);
    expect(html).not.toMatch(/Request and propose|Propose YES/);
  });
  it('says so when the chain or the database cannot be read', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.live.mockRejectedValue(new Error('rpc'));
    expect(await page([row(1)])).toContain('The chain could not be read');
    h.queue.mockRejectedValue(new Error('db'));
    const html = await streamedHtml(await SettlementPage({ searchParams: Promise.resolve({ net: 'testnet' }) }));
    expect(html).toContain('The queue could not be read');
    log.mockRestore();
  });
  it('is calm when everything is finished', async () => {
    expect(await page([])).toContain('Every market is finished');
  });
});

describe('a countdown that reached its end', () => {
  const until = (at: number, asks: boolean) => streamedHtml(createElement(Until, { at, now: NOW, changesStage: asks }));
  it('offers the next step with a click, and never reloads by itself: that would keep an unattended page signed in', async () => {
    expect(await until(NOW, true)).toMatch(/>now<\/time> <button[^>]*>Show the next step<\/button>/);
    expect(await until(NOW + 60, true)).not.toContain('<button');
    expect(await until(NOW, false)).not.toContain('<button');
    expect(readFileSync('src/app/probex-console-internal/settlement/Until.tsx', 'utf8')).not.toMatch(/setTimeout|useEffect/);
  });
});

describe('how far the public pages are behind', () => {
  it('says that finished markets still show as waiting, and offers to show them', async () => {
    h.live.mockResolvedValue(new Map([[row(1).marketAddress, { state: 'RESOLVED', oracleState: 'SETTLED', disputeEndsAt: null, proposed: null }]]));
    const html = await page([row(1)]);
    expect(html).toContain('1 market is final on chain, but the site still shows it as waiting');
    expect(html).toMatch(/<button[^>]*>Show it on the site<\/button>/);
    expect(html).toContain('Every market is finished');
  });
  it('is silent when the site shows what the chain says', async () => {
    h.live.mockResolvedValue(new Map([[row(1).marketAddress, { state: 'CLOSED', oracleState: 'NONE', disputeEndsAt: null, proposed: null }]]));
    expect(await page([row(1)])).not.toContain('on the site</button>');
  });
  it('gives the age of the site data beside Update site, and warns after a day', async () => {
    expect(await page([])).toMatch(/up to 2026-12-25 07:00 UTC, 3 hours ago/);
    h.siteTime.mockResolvedValue(NOW - 50 * HOUR);
    expect(await page([])).toMatch(/text-warning[^>]*>[^<]*2 days ago/);
    h.siteTime.mockRejectedValue(new Error('rpc'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await page([])).toMatch(/could not be read.*Update site<\/button>/);
    log.mockRestore();
  });
});
