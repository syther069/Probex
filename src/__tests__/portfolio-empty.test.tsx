import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** A wallet that traded, and one that never did: on 2026-12-26 the owner connected the second and thought the trades were lost. */
const TRADER = '0xD2D9e18483eCF90b799Ce31C5bbAcb28aC8fb7Ad';
const EMPTY = '0x1234567890AbcdEF1234567890aBcdef12345678';
const s = vi.hoisted(() => ({ wallet: undefined as string | undefined, trade: {} as Record<string, unknown> }));
const idle = () => ({ mutate: () => undefined, connect: () => undefined, disconnect: () => undefined, switchChain: () => undefined, connectors: [], data: undefined });
vi.mock('wagmi', () => ({
  useAccount: () => ({ address: s.wallet, isConnected: !!s.wallet, chain: { id: 5042002 } }),
  usePublicClient: () => undefined, useWalletClient: idle, useConnect: idle, useDisconnect: idle, useSwitchChain: idle, useBalance: idle,
}));
vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('@/components/network/TradeNetwork', () => ({ useTradeNetwork: () => s.trade, useWalletNetwork: () => s.trade }));
vi.mock('@/components/wallet/ConnectWalletButton', () => ({ default: () => null }));
const { default: PortfolioClient } = await import('@/app/portfolio/PortfolioClient');

const QUESTION = 'Will the Fed cut rates?';
const facts = { question: QUESTION, category: 'ECONOMICS', closeTime: 4_000_000_000, resolved: false, status: 'OPEN', result: null };
const position = {
  marketId: 'm', marketAddress: '0x1', question: QUESTION, stage: 'trading', outcome: null, disputeDeadline: null, closeTime: 4_000_000_000, yesPriceMicro: '500000', claim: null, no: null, facts,
  yes: { tokensRaw: '10000000', valueRaw: '5000000', costRaw: '4000000', pnlRaw: '1000000', avgPriceMicro: '400000' },
};
const entry = {
  marketId: 'm', marketAddress: '0x1', side: 'YES', status: 'open', result: null, paidRaw: '4000000', receivedRaw: '0', valueRaw: '5000000', pnlRaw: '1000000', final: false, known: true,
  sides: [{ token: 'YES', boughtRaw: '10000000', heldRaw: '10000000', paidRaw: '4000000', avgPriceMicro: '400000' }], firstAt: null, lastAt: null, lastBlock: 1, trades: [], facts,
};
const finished = { ...entry, status: 'sold', final: true };

let client: QueryClient;
const key = (wallet: string) => ['portfolio', s.trade.id, wallet.toLowerCase()];
/** What the server answered for one wallet. */
const answered = (wallet: string, over: object = {}, pools: object[] | null = []) => {
  client.setQueryData(key(wallet), { enabled: true, source: 'arc-chain', complete: true, positions: [], history: [], unsaved: [], ...over });
  if (pools) client.setQueryData(['older-pools', wallet.toLowerCase()], pools);
};
const html = () => renderToStaticMarkup(<QueryClientProvider client={client}><PortfolioClient /></QueryClientProvider>);
const page = () => html().replace(/<[^>]+>/g, '\n').replace(/&#x27;/g, "'").split('\n').map((t) => t.trim()).filter(Boolean).join(' | ');
const SAYS_NOTHING_THERE = /no trades|no positions|no open positions|Positions 0|History 0/i;

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
  client = new QueryClient();
  s.wallet = EMPTY;
  s.trade = { id: 'testnet', version: 'v2_1', accounts: false, testnet: true, explorer: 'https://explorer.test', chain: { id: 5042002, name: 'Arc Testnet' } };
});

describe('a wallet without trades', () => {
  it('is named, with the network, what to do about another wallet, and the way to the markets', () => {
    answered(EMPTY);
    const shown = page();
    expect(shown).toContain('0x1234…5678 has no trades on Arc Testnet');
    expect(shown).toContain('If you traded with another wallet, switch to it in your wallet app.');
    expect(html()).toMatch(/href="\/markets"[^>]*>(<[^>]*>)*Browse markets/);
  });

  it('is not told it has no trades when its old pool stakes are on the same page', () => {
    answered(EMPTY, {}, [{ marketId: 'p', side: 0, claimed: false, isResolved: false, userWon: null, payout: 0 }]);
    const shown = page();
    expect(shown).toContain('0x1234…5678 has no trades in the current markets on Arc Testnet');
    expect(shown).toContain('Its stakes in older pool markets are further down this page.');
    expect(shown).toContain('If you traded with another wallet');
  });

  it('is told only about the current markets until the old pools are read', () => {
    answered(EMPTY, {}, null);
    expect(page()).toContain('has no trades in the current markets on Arc Testnet');
  });

  it('says "positions" on V3, which has no history to say more', () => {
    s.trade = { ...s.trade, id: 'mainnet', version: 'v3', testnet: false, chain: { id: 5042, name: 'Arc' } };
    answered(EMPTY, { history: null });
    expect(page()).toContain('0x1234…5678 has no positions on Arc');
  });

  it('with only finished markets is pointed to its history, as before', () => {
    answered(EMPTY, { history: [finished] });
    expect(page()).toContain('No open positions | The markets you finished are in your history');
  });
});

describe('a read that is not complete never says there is nothing', () => {
  it.each([
    ['some markets could not be read', { complete: false }],
    ['Arc could not be read at all', { complete: false, source: 'index' }],
    ['some markets could not be read, and the known ones are finished', { complete: false, history: [finished] }],
  ])('%s', (_name, over) => {
    answered(EMPTY, over);
    const shown = page();
    expect(shown).not.toMatch(SAYS_NOTHING_THERE);
    expect(shown).toMatch(/could not be read/);
    expect(shown).toContain('0x1234…5678');
    expect(shown.match(/Try again/g)).toHaveLength(1);
    // Nothing known is a dash, not zero dollars.
    expect(shown).not.toContain('$0.00');
  });

  it('an answer that failed after an empty one leaves only the error and its "Try again"', () => {
    answered(EMPTY);
    client.getQueryCache().find({ queryKey: key(EMPTY) })!.setState({ status: 'error', error: new Error('Portfolio is temporarily unavailable') });
    const shown = page();
    expect(shown).toContain('Portfolio is temporarily unavailable');
    expect(shown).not.toMatch(/no trades|no positions/i);
    expect(shown.match(/Try again/g)).toHaveLength(1);
  });

  it('still lists what was read', () => {
    answered(EMPTY, { complete: false, positions: [position], history: [entry] });
    const shown = page();
    expect(shown).toContain(QUESTION);
    expect(shown).toContain('Some markets could not be read just now');
  });
});

describe('switching the wallet in the wallet app', () => {
  it('shows the new wallet at once, and never a row, number or name of the one before', () => {
    answered(TRADER, { positions: [position], history: [entry] });
    s.wallet = TRADER;
    expect(page()).toContain(QUESTION);
    expect(page()).toContain('0xD2D9…b7Ad');

    // The first frame after the switch: nothing is known about the new wallet yet.
    s.wallet = EMPTY;
    let shown = page();
    expect(html()).toContain('aria-label="Loading your positions"');
    expect(shown).toContain('0x1234…5678');
    for (const old of [QUESTION, '0xD2D9…b7Ad', '$5.00', 'Positions 1', 'History 1']) expect(shown).not.toContain(old);
    expect(shown).not.toMatch(SAYS_NOTHING_THERE);

    answered(EMPTY);
    shown = page();
    expect(shown).toContain('0x1234…5678 has no trades on Arc Testnet');
    expect(shown).not.toContain(QUESTION);

    s.wallet = TRADER;
    shown = page();
    expect(shown).toContain(QUESTION);
    expect(shown).not.toContain('0x1234…5678');
  });

  it('a late answer for the wallet before does not reach the new one', () => {
    s.wallet = EMPTY;
    answered(EMPTY);
    answered(TRADER, { positions: [position], history: [entry] });
    expect(page()).not.toContain(QUESTION);
  });
});
