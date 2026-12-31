import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wholeCents } from '@/components/ui/format';
import { balanceText } from '@/hooks/useArcUsdcBalance';
import { toListedMarket } from '@/lib/exchange/listed';
import { readMarket } from '@/lib/exchange/types';
import { amountText } from '@/lib/exchange/words';
import { MARKET_SORT_LABELS, sortsOf } from '@/lib/market-sort';
import { marketJson } from './fixtures/exchange';

const s = vi.hoisted(() => ({ trade: {} as Record<string, unknown> }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/markets' }));
vi.mock('next/dynamic', () => ({ default: () => (p: { sorts?: readonly string[] }) => (p.sorts ? <i>{`drawer:${p.sorts.join(',')}`}</i> : null) }));
vi.mock('wagmi', () => ({ useReadContracts: () => ({ data: undefined }), useAccount: () => ({}), usePublicClient: () => ({}), useWalletClient: () => ({}) }));
vi.mock('@/hooks/useWallet', () => ({ useWallet: () => ({ isWrongNetwork: false }) }));
vi.mock('@/components/markets/LiveActivity', () => ({ default: () => null }));
vi.mock('@/components/network/TradeNetwork', () => ({ useTradeNetwork: () => s.trade, useWalletNetwork: () => ({ id: 'mainnet' }) }));
const { default: MarketsClient } = await import('@/app/markets/MarketsClient');
const { default: NetworkPill } = await import('@/components/layout/NetworkPill');
const { NetworkProvider } = await import('@/components/network/NetworkProvider');

const NOW = 1_800_000_000;
const page = (over: object) => {
  s.trade = { version: 'exchange', testnet: false, local: false, accounts: false, chain: { id: 5042 }, ...over };
  return renderToStaticMarkup(<MarketsClient markets={[toListedMarket(readMarket(marketJson()))]} signalCoverage={{}} renderedAt={NOW} />).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
};

describe('the Markets list on mainnet', () => {
  it('speaks of no AI, no X and no claims, and sorts by what is known', () => {
    const shown = page({});
    expect(shown).toContain('Trades use real USDC on Arc mainnet.');
    expect(shown).toContain('sorted by closing soon');
    expect(shown).toContain('drawer:closingSoon,liquidity');
    // The heading over the price column, and the card about the Portfolio.
    expect(shown).toContain('|Market|Market price|Trade|');
    expect(shown).toContain('your waiting orders');
    expect(shown).toContain('No price yet');
    expect(shown).not.toMatch(/\bAI\b|X lean|disagree|claim|forecast/i);
  });
  it('says that a market ended without a trade, and never that it waits for a result', async () => {
    const { MarketRow } = await import('@/components/markets/MarketRow');
    const { default: ExchangeMarketClient } = await import('@/components/exchange/ExchangeMarketClient');
    const END = 1_800_090_000;
    const json = { ...marketJson(), trading: false, now: END };
    const text = (node: ReactNode) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
    s.trade = { version: 'exchange', testnet: false, local: false, accounts: false, exchange: null, chain: { id: 5042, name: 'Arc' }, settlement: { live: true, singleOperator: false, arbiterMultisig: false } };
    const row = (over: object) => text(<MarketRow market={toListedMarket(readMarket({ ...json, ...over }))} onFollow={() => {}} onFade={() => {}} now={END} />);
    expect(row({ status: 'new' })).toMatch(/\|Ended\|.*\|Ended without a trade\|.*View market/);
    expect(row({ status: 'new' })).not.toMatch(/result|Resolution/i);
    expect(row({ status: 'open' })).toContain('Awaiting result');
    const page = (over: object) => text(<ExchangeMarketClient initial={readMarket({ ...json, ...over })} renderedAt={END} />);
    expect(page({ status: 'new' })).toContain('This market ended without a trade. Nobody has anything in it, so it needs no result.');
    expect(page({ status: 'new' })).not.toMatch(/Awaiting the recorded result|Pending resolution|Waiting for the result/);
    expect(page({ status: 'open' })).toContain('Awaiting the recorded result');
    // A market that is over has no price, and none will come.
    for (const over of [{ status: 'open' }, { status: 'new' }, { status: 'final', outcome: 'yes' }]) { expect(page(over)).toContain('Trading has ended, so there is no price any more.'); expect(page(over)).not.toContain('No price yet. A price needs orders'); }
    expect(text(<ExchangeMarketClient initial={readMarket({ ...json, status: 'open', trading: true, now: NOW })} renderedAt={NOW} />)).toContain('No price yet. A price needs orders');
    // The market page has no forecast to speak of, open or closed.
    for (const over of [{ status: 'new' }, { status: 'open' }, { status: 'open', trading: true, now: NOW }]) expect(page(over)).not.toMatch(/\bAI\b|forecast/i);
  });
  it('stays as it is on testnet', () => {
    const shown = page({ version: 'v2_1', testnet: true });
    for (const part of ['Where the AI, X and the price disagree. Trades use test USDC on Arc Testnet.', '|Market price|AI forecast|X lean|', 'sorted by biggest ai gap', '|Market|Market, AI and X|Trade|', 'what you can claim']) expect(shown).toContain(part);
    expect(sortsOf(false)).toEqual(Object.keys(MARKET_SORT_LABELS));
  });
});

describe('the network button', () => {
  beforeEach(() => { vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet'); vi.stubEnv('NEXT_PUBLIC_NETWORK_SWITCH', 'true'); });
  afterEach(() => vi.unstubAllEnvs());
  const html = (node: ReactNode) => renderToStaticMarkup(<NetworkProvider>{node}</NetworkProvider>);
  it('is right in the first picture: the server sends both, and the page shows the one of its network', () => {
    const first = html(<NetworkPill />);
    expect(first).toMatch(/<span data-only-network="testnet"[^>]*>.*?Network: Arc Testnet\./);
    expect(first).toMatch(/<span data-only-network="mainnet"[^>]*>.*?Network: Arc[^T]*\. Change network/);
  });
  it('is one plain label while the switch is off', () => {
    vi.stubEnv('NEXT_PUBLIC_NETWORK_SWITCH', 'false');
    expect(html(<NetworkPill />)).not.toContain('data-only-network');
  });
});

describe('a balance', () => {
  it('is cut to cents the same way in the header, the Portfolio and the trade box', () => {
    const raw = 985_759_999n;
    expect([balanceText(raw), wholeCents(raw), amountText(raw, 'USDC')]).toEqual(['985.75', 985.75, '985.75 USDC']);
    expect([balanceText(0n), balanceText(9_999n), balanceText(1_234_567_890n)]).toEqual(['0.00', '0.00', '1234.56']);
  });
});
