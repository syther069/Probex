import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wholeCents } from '@/components/ui/format';
import { balanceText } from '@/hooks/useArcUsdcBalance';
import { toListedMarket } from '@/lib/exchange/listed';
import { readMarket } from '@/lib/exchange/types';
import { amountText } from '@/lib/exchange/words';
import { followSideOf, winningToken } from '@/lib/market-display';
import { MARKET_SORT_LABELS } from '@/lib/market-sort';
import type { AISignal } from '@/lib/signal-intelligence/types';
import type { ForecastSummary } from '@/lib/signal-intelligence/forecast-summary';
import { marketJson } from './fixtures/exchange';

const s = vi.hoisted(() => ({ trade: {} as Record<string, unknown> }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/markets' }));
vi.mock('next/dynamic', () => ({ default: () => (p: { sorts?: readonly string[] }) => (p.sorts ? <i>{`drawer:${p.sorts.join(',')}`}</i> : null) }));
vi.mock('wagmi', () => ({ useReadContracts: () => ({ data: undefined }), useAccount: () => ({}), usePublicClient: () => ({}), useWalletClient: () => ({}) }));
vi.mock('@/hooks/useWallet', () => ({ useWallet: () => ({ isWrongNetwork: false }) }));
vi.mock('@/components/markets/LiveActivity', () => ({ default: () => null }));
vi.mock('@/components/network/TradeNetwork', () => ({ useTradeNetwork: () => s.trade, useWalletNetwork: () => ({ id: 'mainnet' }) }));
const { default: MarketsClient } = await import('@/app/markets/MarketsClient');
const { NetworkProvider } = await import('@/components/network/NetworkProvider');

const NOW = 1_800_000_000;
const FORECAST: ForecastSummary = { probability: 62, confidence: 60, prediction: 'YES', agreement: { agree: 2, total: 3, family: 'Grok' } };
const page = (over: object, ai?: ForecastSummary) => {
  s.trade = { version: 'exchange', testnet: false, local: false, accounts: false, chain: { id: 5042 }, ...over };
  return renderToStaticMarkup(<MarketsClient markets={[toListedMarket(readMarket(marketJson()), ai)]} signalCoverage={{}} renderedAt={NOW} />).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
};

describe('the Markets list on mainnet', () => {
  it('is the list of testnet: the same columns, legend, order and sorts, with the forecast that was made', () => {
    const shown = page({}, FORECAST);
    for (const part of ['Where the AI, X and the price disagree. Trades use real USDC on Arc mainnet.', '|Market price|', '|AI forecast|', '|X lean|', 'The chance of YES that the trades show.', 'The chance of YES our AI agents give.', 'The share of the posts we read on X that expect YES.', 'sorted by biggest ai gap', '|Market|Market, AI and X|Trade|', `drawer:${Object.keys(MARKET_SORT_LABELS).join(',')}`]) expect(shown).toContain(part);
    expect(shown).toMatch(/AI \|62%/); expect(shown).toContain('2 of 3 agents agree'); expect(shown).toContain('AI output can be wrong. Not financial advice.');
    expect(shown).toContain('An order waits until someone takes the other side.');
    // No tab for a kind of market that this network does not have.
    expect(shown).not.toMatch(/X Intents \|0/); expect(shown).toContain('|Probex|');
    // Only what really differs stays different.
    expect(shown).toContain('your waiting orders'); expect(shown).not.toMatch(/claim/i);
  });
  it('shows no forecast where none was made, in the words of testnet, and no X number that does not exist', () => {
    const shown = page({});
    expect(shown).toContain('No Probex forecast'); expect(shown).not.toMatch(/AI \|\d/); expect(shown).not.toMatch(/\|X \|\d/); expect(shown).toContain('No price yet');
    expect(page({}, FORECAST)).toContain('No price yet');
  });
  it('keeps YES the result when the AI said NO', () => {
    const { toListed, winner } = { toListed: (over: object, ai?: ForecastSummary) => toListedMarket(readMarket({ ...marketJson(), status: 'final', trading: false, ...over }), ai), winner: (m: ReturnType<typeof toListedMarket>) => winningToken(m.outcome, followSideOf(m.analysis)) };
    const no: ForecastSummary = { ...FORECAST, probability: 20, prediction: 'NO' };
    for (const ai of [undefined, FORECAST, no]) { expect(winner(toListed({ outcome: 'yes' }, ai))).toBe('YES'); expect(winner(toListed({ outcome: 'no' }, ai))).toBe('NO'); expect(toListed({ outcome: 'cancelled' }, ai).outcome).toBe('CANCELLED'); }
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
  });
  it('says before any market is opened that it is real USDC, new and not audited', () => {
    expect(page({})).toContain('Trades use real USDC on Arc mainnet. The contract is new, and no outside firm has audited it.');
    expect(page({ version: 'v2_1', testnet: true })).not.toMatch(/audited|real USDC/);
  });
  it('stays as it is on testnet', () => {
    const shown = page({ version: 'v2_1', testnet: true });
    for (const part of ['Where the AI, X and the price disagree. Trades use test USDC on Arc Testnet.', '|Market price|', '|AI forecast|', '|X lean|', 'The chance of YES that the trades show.', 'The chance of YES our AI agents give.', 'The share of the posts we read on X that expect YES.', 'sorted by biggest ai gap', '|Market|Market, AI and X|Trade|', 'what you can claim']) expect(shown).toContain(part);
  });
});

describe('the market page on mainnet', () => {
  const at = (over: object) => readMarket({ ...marketJson(), status: 'open', trading: true, now: NOW, ...over });
  const text = (node: ReactNode) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
  const signal = (agentName: string, probability: number) => ({
    id: agentName, marketId: 'm', agentId: `${agentName}-0123456789abcdef`, agentName: `${agentName} Agent (Grok)`, modelProvider: 'xAI', modelName: 'grok-4.7', modelVersion: 'grok-4.7', generatedAt: new Date(NOW * 1000).toISOString(),
    snapshotAt: new Date(NOW * 1000).toISOString(), question: 'q', category: 'Crypto', timeHorizon: '1 day', probability, confidenceRange: [probability - 0.1, probability + 0.1], confidence: 0.6, supportingFactors: [`Reason of ${agentName}`],
    contradictingFactors: ['Against'], sources: [{ name: 'A source', url: 'https://example.com', accessedAt: new Date(NOW * 1000).toISOString() }], previousSignalId: null, originalAnalysis: '{}', snapshot: {}, analysisHash: 'a'.repeat(64),
    status: 'pending', finalResult: null, resolvedAt: null, resolutionSourceUrl: null, settlementTransactionHash: null,
  }) as AISignal;
  const page = async (forecast: ForecastSummary | null, signals: AISignal[], over: object = {}) => {
    const { default: ExchangeMarketClient } = await import('@/components/exchange/ExchangeMarketClient');
    s.trade = { id: 'mainnet', version: 'exchange', testnet: false, local: false, accounts: false, exchange: null, chain: { id: 5042, name: 'Arc' }, settlement: { live: true, singleOperator: false, arbiterMultisig: false } };
    return text(<ExchangeMarketClient initial={at(over)} renderedAt={NOW} forecast={forecast} signals={signals} />);
  };
  it('has the forecast card, the agents and their reasons, as on testnet', async () => {
    const shown = await page(FORECAST, [signal('Base Rate', 0.62), signal('Red Team', 0.4), signal('Inside View', 0.7)], { book: { bids: [{ cents: 40, amount: '1000000' }], asks: [{ cents: 44, amount: '1000000' }] } });
    for (const part of ['Market says', 'AI says', '|62%|', '20 pts apart.', 'The AI is more confident in YES than the market.', 'Why the AI thinks so', 'AI agents', '2 of 3 agents agree', 'Base Rate', 'Reason of Red Team', 'Median']) expect(shown).toContain(part);
    expect(shown).toContain(at({}).sourceName);
  });
  it('says plainly when there is none, and never that one is on its way', async () => {
    const shown = await page(null, []);
    expect(shown).toContain('No Probex forecast for this market yet.'); expect(shown).toContain('No AI forecast yet'); expect(shown).toMatch(/starts? .* by hand/);
    expect(shown).not.toMatch(/scheduled|queued|refreshes automatically|\d+ pts apart/);
    expect(await page(null, [], { trading: false, paused: true })).toContain('No AI forecast yet');
    const over = await page(null, [], { trading: false, status: 'settling', now: 1_800_090_000 });
    expect(over).toContain('No forecast was made before trading ended.');
  });
  it('does not mix up a forecast without a price', async () => {
    const shown = await page(FORECAST, []);
    expect(shown).toContain('No price yet. A price needs orders that wait on both sides.'); expect(shown).not.toMatch(/pts apart|loading/i);
  });
});

describe('a balance', () => {
  it('is cut to cents the same way in the header, the Portfolio and the trade box', () => {
    const raw = 985_759_999n;
    expect([balanceText(raw), wholeCents(raw), amountText(raw, 'USDC')]).toEqual(['985.75', 985.75, '985.75 USDC']);
    expect([balanceText(0n), balanceText(9_999n), balanceText(1_234_567_890n)]).toEqual(['0.00', '0.00', '1234.56']);
  });
});
