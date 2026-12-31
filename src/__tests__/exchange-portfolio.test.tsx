import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toHistory, toPosition } from '@/lib/exchange/portfolio';
import { BadAnswer, readPortfolio } from '@/lib/exchange/types';
import { historyJson, holdingJson, lineJson, MARKET, marketJson, orderJson, portfolioJson, WALLET } from './fixtures/exchange';
import { closed } from './fixtures/closed';

const s = vi.hoisted(() => ({ wallet: undefined as string | undefined, wrong: false }));
vi.mock('wagmi', () => ({ useAccount: () => ({ address: s.wallet }), usePublicClient: () => ({}), useWalletClient: () => ({ data: {} }) }));
vi.mock('@/hooks/useWallet', () => ({ useWallet: () => ({ isWrongNetwork: s.wrong, switchChain: () => undefined }) }));
vi.mock('@/components/network/TradeNetwork', () => ({ useTradeNetwork: () => ({ id: 'mainnet', version: 'exchange', local: true, testnet: false, live: true, explorer: 'https://explorer.test', exchange: `0x${'e5'.repeat(20)}`, usdc: `0x36${'0'.repeat(38)}`, chain: { id: 31337, name: 'Arc' } }), useWalletNetwork: () => ({ id: 'mainnet' }), MarketNetwork: () => null }));
vi.mock('@/components/wallet/ConnectWalletButton', () => ({ default: () => <button>Sign in</button> }));
const { default: MergePairs } = await import('@/components/exchange/MergePairs');
const { default: ExchangePortfolio } = await import('@/components/exchange/ExchangePortfolio');

const holding = (over: object = {}, market: object = {}) => readPortfolio(portfolioJson({ markets: [holdingJson(over, market)] })).markets[0];
const both = { bids: [{ cents: 50, amount: '1000000' }], asks: [{ cents: 54, amount: '1000000' }] };
const final = (outcome: string) => ({ status: 'final', outcome, trading: false });

describe('the answer of the server', () => {
  it('is taken strictly', () => {
    expect(readPortfolio(portfolioJson())).toMatchObject({ usdc: 98_384_999n, complete: true, markets: [{ yes: 4_000_000n, history: { yes: { paid: 1_600_000n } } }] });
    expect(readPortfolio(portfolioJson({ markets: [holdingJson({ history: null })] })).markets[0].history).toBeNull();
    for (const change of [{ complete: 'yes' }, { held: 1 }, { usdc: '-1' }, { markets: {} }, { markets: [holdingJson({ history: undefined })] }, { markets: [holdingJson({}, { question: 'Another?' })] },
      { markets: [holdingJson({ history: historyJson({ lines: [lineJson({ kind: 'claim' })] }) })] }, { otherMarkets: ['x'] }]) {
      expect(() => readPortfolio(portfolioJson(change)), JSON.stringify(change).slice(0, 90)).toThrow(BadAnswer);
    }
  });
});

describe('a position', () => {
  it('has a value and a profit only while both sides wait, and the profit is after the fee', () => {
    expect(toPosition(holding())!.yes).toMatchObject({ tokensRaw: '4000000', valueRaw: null, pnlRaw: null, avgPriceMicro: '400000' });
    expect(toPosition(holding({}, { book: both }))!.yes).toMatchObject({ valueRaw: '2080000', pnlRaw: String(2_080_000 - 1_600_000 - 16_000) });
    expect(toPosition(holding({ yes: '0' }))).toBeNull();
  });
  it('has no cost when the history does not explain it, and none per side after a merge', () => {
    expect(toPosition(holding({ history: null }, { book: both }))!.yes).toMatchObject({ valueRaw: '2080000', pnlRaw: null, avgPriceMicro: null });
    expect(toPosition(holding({ history: historyJson({ merged: '1000000' }) }, { book: both }))!.yes).toMatchObject({ pnlRaw: null, avgPriceMicro: '400000' });
  });
  it('says that a winner is paid without doing anything, and leaves lost tokens to the history', () => {
    const won = toPosition(holding({}, final('yes')))!;
    expect(won).toMatchObject({ claim: null, yes: { valueRaw: '4000000' } });
    expect(won.note).toBe('YES won. The payment is on its way to your wallet.');
    expect(toPosition(holding({}, final('no')))).toBeNull();
    expect(toPosition(holding({}, final('cancelled')))).toMatchObject({ yes: { valueRaw: '2000000' }, note: 'Cancelled. Each share pays $0.50, and it is on its way to your wallet.' });
  });
});

describe('the history of a market', () => {
  const paid = (usdc: string, over: object = {}) => ({ yes: '0', history: historyJson({ paidOut: usdc, lines: [lineJson(), lineJson({ kind: 'payout', cents: null, usdc, fee: '0', ...over })] }) });
  it.each<[string, object, object, string, string | null]>([
    ['open without a price', {}, {}, 'Open', null],
    ['won, not paid yet', {}, final('yes'), 'Won, not paid yet', '2384000'],
    ['won and paid', paid('4000000'), final('yes'), 'Won and paid', '2384000'],
    ['lost', {}, final('no'), 'Lost', '-1616000'],
    ['lost, and somebody closed it on Arc', paid('0'), final('no'), 'Lost', '-1616000'],
    ['cancelled and paid back', paid('2000000'), final('cancelled'), 'Paid back', '384000'],
    ['cancelled, not paid yet', {}, final('cancelled'), 'Cancelled, not paid yet', '384000'],
    ['settling', {}, { status: 'settling', trading: false }, 'Waiting for the result', null],
  ])('%s', (_name, over, market, label, pnl) => {
    const entry = toHistory(holding(over, market))!;
    expect([entry.words!.label, entry.pnlRaw]).toEqual([label, pnl]);
    expect(JSON.stringify(entry.words)).not.toMatch(/claim/i);
  });
  it('adds up: received plus value, less paid and fees', () => {
    const sold = historyJson({
      yes: { bought: '4000000', paid: '1600000', sold: '3000000', got: '1500000', fees: '31000' }, no: { bought: '1000000', paid: '500000', sold: '0', got: '0', fees: '0' }, merged: '1000000',
      lines: [lineJson(), lineJson({ kind: 'sell', yes: '3000000', cents: 50, usdc: '1500000', fee: '15000' }), lineJson({ kind: 'merge', yes: '1000000', no: '1000000', cents: null, usdc: '1000000', fee: '0' })],
    });
    const entry = toHistory(holding({ yes: '0', history: sold }))!;
    expect(entry).toMatchObject({ status: 'sold', side: 'BOTH', paidRaw: '2100000', receivedRaw: '2500000', feesRaw: '31000', valueRaw: '0', pnlRaw: '369000', known: true });
    expect(entry.trades.map((t) => [t.kind, t.side, t.tokensRaw, t.usdcRaw, t.feeRaw])).toEqual([['buy', 'YES', '4000000', '1600000', '16000'], ['sell', 'YES', '3000000', '1500000', '15000'], ['merge', 'BOTH', '1000000', '1000000', '0']]);
  });
  it('names a payment that USDC refused, and is empty for a market with only a waiting order', () => {
    expect(toHistory(holding(paid('4000000', { held: true }), final('yes')))!.words!.text).toContain('USDC refused the payment of $4.00, so the exchange keeps it for you');
    expect(toHistory(holding({ yes: '0', history: historyJson({ lines: [] }) }))).toBeNull();
    expect(toHistory(holding({ history: null }))).toMatchObject({ known: false, paidRaw: null, pnlRaw: null, trades: [] });
  });
});

describe('the page', () => {
  let client: QueryClient;
  const words = (data?: Record<string, unknown>) => {
    if (data) client.setQueryData(['exchange-portfolio', WALLET], readPortfolio(data));
    return renderToStaticMarkup(<QueryClientProvider client={client}><ExchangePortfolio /></QueryClientProvider>)
      .replace(/<[^>]+>/g, '|').replace(/&#x27;/g, "'").replace(/\|+/g, '|');
  };
  beforeEach(() => { client = new QueryClient(); s.wallet = WALLET; s.wrong = false; });

  it('shows cash cut to cents, positions, waiting orders and history, and never offers a claim', () => {
    const order = orderJson();
    const shown = words(portfolioJson({ orders: [order], needed: '4060000' }));
    for (const part of ['Cash', '$98.38 test USDC', 'In waiting orders', '$4.06 test USDC', 'Positions 1', 'Orders 1', 'History 1', 'Unknown']) expect(shown).toContain(part);
    for (const data of [portfolioJson(), portfolioJson({ markets: [holdingJson({}, final('yes'))] }), portfolioJson({ markets: [] }), portfolioJson({ complete: false }), portfolioJson({ held: '4000000' })]) {
      expect(words(data)).not.toMatch(/claim/i);
    }
    s.wallet = undefined;
    expect(words()).toContain('Connect your wallet to see your portfolio');
    expect(words()).not.toMatch(/claim|Probex account/i);
  });
  it('says what is not known instead of a zero or a part', () => {
    const part = words(portfolioJson({ complete: false, markets: [holdingJson({ history: null }, { book: both })] }));
    expect(part).toContain('has not been read completely');
    expect(part).toMatch(/Profit and loss\|[^$]*—/);
    expect(part).not.toContain('Positions 0');
    expect(words(portfolioJson({ complete: false, markets: [] }))).toContain('Some markets could not be read');
    expect(words(portfolioJson({ markets: [] }))).toContain('has no trades on Arc');
    // A position without a price is left out of the sum, and the page says so.
    expect(words(portfolioJson())).toMatch(/1 market has no price now/);
    expect(words(portfolioJson({ otherMarkets: [MARKET] }))).toContain('1 market you traded in is not on this site');
  });
  it('has "Cancel all on Arc" at any time: without orders, and when our server never answered', async () => {
    const all = 'Cancel all on Arc';
    expect(words(portfolioJson())).toContain(all);
    expect(words(portfolioJson({ markets: [] }))).toContain(all);
    client = new QueryClient({ defaultOptions: { queries: { retryOnMount: false } } });
    await client.prefetchQuery({ queryKey: ['exchange-portfolio', WALLET], queryFn: () => Promise.reject(new Error('down')), retry: false });
    const down = words();
    expect(down).toContain('Try again');
    expect(down).toContain('It needs only your wallet and Arc, not our server.');
    expect(down.split(all)).toHaveLength(2);
    s.wallet = undefined;
    expect(words()).not.toContain(all);
  });
  it('offers to send a held payment, and says why it is held', () => {
    const shown = words(portfolioJson({ held: '4000000' }));
    expect(shown).toContain('USDC refused a payment to this wallet');
    expect(shown).toContain('$4.00 test USDC');
    expect(shown).toContain('Send it to my wallet');
    expect(words(portfolioJson())).not.toContain('Send it to my wallet');
  });
});

describe('on a mainnet that is closed', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); vi.doUnmock('@/lib/request-network'); vi.doUnmock('@/lib/networks'); });
  const portfolio = async (shut: boolean) => {
    vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet'); vi.stubEnv('NODE_ENV', 'production'); vi.stubEnv('NEXT_PUBLIC_EXCHANGE_LOCAL', 'true');
    vi.resetModules();
    if (shut) vi.doMock('@/lib/networks', closed);
    vi.doMock('@/lib/request-network', () => ({ getRequestNetwork: async () => 'mainnet' }));
    return (await import('@/app/portfolio/page')).default();
  };
  it('the portfolio page has nothing', async () => {
    expect(await portfolio(true)).toBeNull();
  });
  it('and it is there now that mainnet is open', async () => {
    expect(await portfolio(false)).not.toBeNull();
  });
});

describe('pairs of YES and NO', () => {
  const T = 1_000_000n; const merge = async () => '';
  const shown = (yes: bigint, no: bigint, status = 'open', question?: string) => renderToStaticMarkup(<MergePairs marketId={MARKET as `0x${string}`} status={status as 'open'} yes={yes} no={no} unit="USDC" question={question} merge={merge} />).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
  it('can be turned back until the result is final, as many as there are of both', () => {
    expect(shown(6n * T, 4n * T)).toContain('4.00 pairs of YES and NO'); expect(shown(6n * T, 4n * T)).toContain('Turn them into 4.00 USDC');
    expect(shown(6n * T, 4n * T, 'settling')).toContain('Turn them into 4.00 USDC'); expect(shown(6n * T, 4n * T, 'open', 'Will it rain?')).toContain('Will it rain?');
    for (const [yes, no, status] of [[6n * T, 0n, 'open'], [0n, 4n * T, 'open'], [6n * T, 4n * T, 'final']] as const) expect(shown(yes, no, status)).toBe('');
  });
});
