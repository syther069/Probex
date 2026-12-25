import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The V3 settlement queue: it comes from the chain, and it puts a wrong proposal in front of the owner. */
const read = vi.hoisted(() => ({ markets: vi.fn(), prices: vi.fn(), saved: vi.fn(), factory: '0x00000000000000000000000000000000000000f3' as string | null }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {} }) }));
vi.mock('@/lib/v2-settlement-store', () => ({ getCloseObservation: read.saved }));
vi.mock('@/lib/v3-chain', async (original) => ({ ...(await original<object>()), readUnsettledMarkets: read.markets }));
vi.mock('@/lib/price-rule', async (original) => ({ ...(await original<object>()), roundsAtClose: read.prices }));
vi.mock('@/lib/networks', async (original) => {
  const real = await original<typeof import('@/lib/networks')>();
  return { ...real, getNetwork: (id: 'testnet' | 'mainnet') => ({ ...real.getNetwork(id), ...(id === 'mainnet' ? { markets: { version: 'v3', factory: read.factory, router: null, deploymentBlock: 1n } } : {}) }) };
});

import V3Queue, { wrongProposals } from '@/app/probex-console-internal/settlement/V3Queue';
import type { SettlementRow } from '@/lib/admin/settlement-queue';
import { readV3Queue, V3_STAGES } from '@/lib/admin/v3-queue';
import { commitmentHash, priceSpec, stableJson } from '@/lib/market-terms';
import type { V3Market } from '@/lib/v3-chain';
import { stringToHex } from 'viem';

const HOUR = 3_600;
const CLOSE = 1_800_000_000;
const NOW = CLOSE + 5 * HOUR;
const at = (n: number) => `0x${String(n).padStart(40, '0')}` as `0x${string}`;
const terms = (question: string, oracle: unknown) => {
  const [category, resolutionCriteria] = ['CRYPTO', 'YES if BTC is at or above $100,000 at close.'];
  return { ancillaryData: stringToHex(stableJson({ question, category, resolutionCriteria })), resolutionSourceHash: commitmentHash({ category, resolutionCriteria, oracle }) };
};
const market = (n: number, over: Partial<V3Market> = {}): V3Market => ({
  address: at(n), marketId: `0x${String(n).repeat(64)}`, marketState: 1, oracleState: 0, closeTime: CLOSE, closedEarlyAt: 0, voidAfter: CLOSE + 100 * HOUR, liveness: 2 * HOUR,
  oracle: at(99), requestKey: `0x${'2'.repeat(64)}`, ...terms(`Question ${n}?`, priceSpec('BTC', 100_000, CLOSE)), request: null, ...over,
});
const request = (state: number, proposedPrice = 0n) => ({ state, bond: 50_000_000n, liveness: 2 * HOUR, requestedAt: CLOSE + HOUR, proposedAt: NOW - HOUR, proposedPrice });
const proposed = (n: number, price: bigint, over = {}) => market(n, { oracleState: 2, request: request(2, price), ...over });
const row = (n: number, over: Partial<SettlementRow> = {}) => ({ marketAddress: at(n), intentId: 'i', kind: 'event', rule: 'The rule', sourceUrl: 'https://opm.gov/', sourceName: 'OPM', ...over }) as SettlementRow;
const html = async (markets: V3Market[], indexed: SettlementRow[] = []) => {
  read.markets.mockResolvedValue({ now: NOW, markets });
  const { rows } = await readV3Queue('mainnet', indexed);
  return renderToStaticMarkup(createElement(V3Queue, { base: '/c', network: 'mainnet', rows }) as never);
};

beforeEach(() => {
  read.factory = '0x00000000000000000000000000000000000000f3';
  read.saved.mockReset().mockResolvedValue(null);
  read.prices.mockReset().mockResolvedValue({ before: { roundId: 1n, price: 102_000, updatedAt: CLOSE - 60 }, after: { roundId: 2n, price: 102_100, updatedAt: CLOSE + 60 } });
});

describe('the second look at a proposal', () => {
  it('says that a result Chainlink contradicts looks wrong, and where to dispute it', async () => {
    const page = await html([proposed(1, 0n)], [row(1)]);
    expect(wrongProposals((await readV3Queue('mainnet', [])).rows)).toMatch(/^One proposed result looks wrong/);
    expect(page).toMatch(/role="alert"[^>]*>This result looks wrong\. NO was proposed but Chainlink was at 102000 before and 102100 after close\. Target 100000\./);
    expect(page).toContain(`/market/0x${'1'.repeat(64)}?network=mainnet#rules`);
  });
  it('is calm about a result that Chainlink agrees with', async () => {
    const page = await html([proposed(1, 10n ** 18n)], [row(1)]);
    expect(page).toContain('Checked: Chainlink was at 102000');
    expect(page).not.toMatch(/looks wrong|role="alert"/);
    expect(wrongProposals((await readV3Queue('mainnet', [])).rows)).toBeNull();
  });
  it('asks the owner to look when it cannot check: an event, a void, or a feed that cannot be read', async () => {
    expect(await html([proposed(1, 0n, terms('Event?', null))])).toContain('Check this yourself. NO was proposed. Compare it with the market&#x27;s source');
    expect(await html([proposed(1, 5n * 10n ** 17n)])).toContain('Check this yourself.');
    read.prices.mockRejectedValue(new Error('rpc'));
    expect(await html([proposed(1, 0n)])).toContain('Chainlink could not be read');
  });
});

describe('the queue', () => {
  it('shows a market the site has not indexed yet, with its question from the chain', async () => {
    const page = await html([market(1)]);
    expect(page).toContain('Question 1?');
    expect(page).toContain('Not on the site yet: press Update site.');
    expect(page).toContain('Request resolution');
  });
  it('says whether the CoinGecko price at close is saved, which is only possible for about a day', async () => {
    const waiting = [market(1, { oracleState: 1, request: request(1) })];
    expect(await html(waiting)).toContain('is not saved yet');
    read.saved.mockResolvedValue({ price: 102_050 });
    expect(await html(waiting)).toContain('CoinGecko price at close, saved: $102050');
  });
  it('offers closing early only for an event market, and a proposal by hand only when its terms are proven', async () => {
    const open = market(1, { marketState: 0, closeTime: NOW + HOUR });
    expect(await html([open], [row(1)])).toContain('Close trading now');
    expect(await html([open], [row(1, { kind: 'price' })])).not.toContain('Close trading now');
    const unknown = await html([market(1, { oracleState: 1, request: request(1), resolutionSourceHash: `0x${'9'.repeat(64)}` })]);
    expect(unknown).toContain('No result can be proposed here');
    expect(unknown).not.toContain('Propose result');
  });
  it('drops a cancelled market once its dispute is closed: the market itself keeps saying "disputed"', async () => {
    const voided = (state: number) => market(1, { marketState: 3, oracleState: 3, request: request(state) });
    expect(await html([voided(3)])).toContain('Cancelled with an open dispute');
    expect(await html([voided(4)])).toContain('Every market is finished.');
  });
  it('has a title for every stage, puts proposals first, and refuses to guess without a factory', async () => {
    expect(V3_STAGES[0][0]).toBe('dispute-window');
    const page = await html([market(1), proposed(2, 10n ** 18n)]);
    expect(page.indexOf('Question 2?')).toBeLessThan(page.indexOf('Question 1?'));
    read.factory = null;
    await expect(readV3Queue('mainnet', [])).rejects.toThrow('not configured');
  });
});
