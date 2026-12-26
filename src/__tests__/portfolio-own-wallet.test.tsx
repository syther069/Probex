import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Signing in with a wallet makes a Probex account with its own address. What the wallet bought by itself before that stays
 * at the wallet's address: on 2026-12-26 it could not be seen, claimed or sold while signed in.
 */
const WALLET = '0xD2D9e18483eCF90b799Ce31C5bbAcb28aC8fb7Ad';
const ACCOUNT = '0x1234567890AbcdEF1234567890aBcdef12345678';
const s = vi.hoisted(() => ({
  wallet: undefined as string | undefined, account: {} as Record<string, unknown>, trade: {} as Record<string, unknown>,
  accountSend: vi.fn(), walletClaim: vi.fn(), walletClient: undefined as object | undefined,
}));
const idle = () => ({ mutate: () => undefined, connect: () => undefined, disconnect: () => undefined, switchChain: () => undefined, connectors: [], data: undefined });
vi.mock('wagmi', () => ({
  useAccount: () => ({ address: s.wallet, isConnected: !!s.wallet, chain: { id: 5042002 } }),
  usePublicClient: () => ({}), useWalletClient: () => ({ data: s.walletClient }), useConnect: idle, useDisconnect: idle, useSwitchChain: idle, useBalance: idle,
}));
vi.mock('next/dynamic', () => ({ default: () => (p: { positions: object[]; usingAccount: boolean }) => <i>{`pools ${p.positions?.length} account=${p.usingAccount}`}</i> }));
vi.mock('@/components/network/TradeNetwork', () => ({ useTradeNetwork: () => s.trade, useWalletNetwork: () => s.trade }));
vi.mock('@/lib/account/useProbexAccount', () => ({ useProbexAccount: () => s.account }));
vi.mock('@/lib/market-trade', () => ({ sendMarketClaim: s.walletClaim }));
vi.mock('@/lib/pending-trades', () => ({ pendingTrades: () => [], rememberTrade: () => undefined, saveTradeNow: async () => undefined }));
vi.mock('@/components/wallet/ConnectWalletButton', () => ({ default: () => null }));
const { default: PortfolioClient } = await import('@/app/portfolio/PortfolioClient');
const { default: WalletShares } = await import('@/components/markets/WalletShares');
const { useMarketClaim } = await import('@/hooks/useMarketClaim');
const { useUnclaimedWinnings } = await import('@/hooks/useUnclaimedWinnings');

const OLD = 'Bought with the wallet?';
const NEW = 'Bought with the account?';
const claim = { kind: 'winning', payoutRaw: '10000000', amountRaw: '10000000', yesRaw: '0', noRaw: '0' };
const position = (question: string, over: object = {}) => ({
  marketId: question, marketAddress: '0x1', question, stage: 'trading', outcome: null, disputeDeadline: null, closeTime: 4_000_000_000, yesPriceMicro: '500000', claim: null, no: null,
  facts: { question, category: 'ECONOMICS', closeTime: 4_000_000_000, resolved: false, status: 'OPEN', result: null },
  yes: { tokensRaw: '10000000', valueRaw: '5000000', costRaw: '4000000', pnlRaw: '1000000', avgPriceMicro: '400000' }, ...over,
});
let client: QueryClient;
const answered = (address: string, over: object = {}, pools: object[] = []) => {
  client.setQueryData(['portfolio', 'testnet', address.toLowerCase()], { enabled: true, source: 'arc-chain', complete: true, positions: [], history: [], unsaved: [], ...over });
  client.setQueryData(['older-pools', address.toLowerCase()], pools);
};
const html = (node: ReactNode) => renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
const words = (node: ReactNode) => html(node).replace(/<[^>]+>/g, '\n').replace(/&#x27;/g, "'").split('\n').map((t) => t.trim()).filter(Boolean).join(' | ');
/** As one sentence, so an address in its own font does not split the text. */
const page = () => words(<PortfolioClient />).replaceAll(' | ', ' ');
const Badge = () => <>{useUnclaimedWinnings()}</>;

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
  vi.clearAllMocks();
  client = new QueryClient();
  s.wallet = WALLET;
  s.walletClient = {};
  s.account = { status: 'signed-in', address: ACCOUNT, account: { address: ACCOUNT, owner: 'wallet', ownerAddress: WALLET }, balance: 7_000_000n, send: s.accountSend, refreshBalance: async () => undefined };
  s.trade = { id: 'testnet', version: 'v2_1', accounts: true, testnet: true, explorer: 'https://explorer.test', chain: { id: 5042002, name: 'Arc Testnet' } };
});

describe('the Portfolio of a Probex account whose wallet traded before', () => {
  it('lists both, and says which shares are in the wallet', () => {
    answered(ACCOUNT, { positions: [position(NEW)] });
    answered(WALLET, { positions: [position(OLD)] });
    const shown = page();
    expect(shown).toContain(NEW);
    expect(shown).toContain(OLD);
    expect(shown.indexOf(NEW)).toBeLessThan(shown.indexOf('In your wallet 0xD2D9…b7Ad'));
    expect(shown.indexOf('In your wallet 0xD2D9…b7Ad')).toBeLessThan(shown.indexOf(OLD));
  });

  it('a new account does not say "no trades" in large above the trades of the wallet', () => {
    answered(ACCOUNT);
    answered(WALLET, { positions: [position(OLD)] });
    const shown = page();
    expect(shown).toContain(OLD);
    expect(shown).not.toContain('has no trades');
    expect(shown).toContain('Your Probex account 0x1234…5678 has not traded yet.');
  });

  it('says nothing about a wallet that never traded, and nothing without a Probex account', () => {
    answered(ACCOUNT, { positions: [position(NEW)] });
    answered(WALLET);
    expect(page()).not.toContain('In your wallet');
    s.account = { status: 'signed-out', address: null, account: null, balance: null };
    answered(WALLET, { positions: [position(OLD)] });
    expect(page()).toContain(OLD);
    expect(page()).not.toContain('In your wallet');
  });

  it('does not hide that the wallet could not be read', () => {
    answered(ACCOUNT, { positions: [position(NEW)] });
    answered(WALLET, { complete: false });
    expect(page()).toContain('Your wallet 0xD2D9…b7Ad could not be read completely');
  });

  it('keeps showing them when the wallet is disconnected, and says what a claim needs', () => {
    s.wallet = undefined; s.walletClient = undefined;
    s.account = { ...s.account, status: 'read-only' };
    answered(ACCOUNT);
    answered(WALLET, { positions: [position(OLD, { stage: 'resolved', outcome: 'YES', claim })] });
    expect(page()).toContain(OLD);
    expect(page()).toContain('Reconnect this wallet to claim');
    expect(html(<PortfolioClient />)).toMatch(/<button[^>]*disabled=""[^>]*>(?:<[^>]*>)*Claim \$10\.00/);
  });

  it('shows the stakes of the wallet in older pool markets, to be claimed by the wallet', () => {
    answered(ACCOUNT);
    answered(WALLET, {}, [{ marketId: 'p', isResolved: true, userWon: true, claimed: false, payout: 3 }]);
    expect(page()).toContain('pools 1 account=false');
  });

  it('counts the claims of both in the menu', () => {
    answered(ACCOUNT, { positions: [position(NEW, { claim })] });
    answered(WALLET, { positions: [position(OLD, { claim })] }, [{ isResolved: true, userWon: true, claimed: false }]);
    expect(words(<Badge />)).toBe('3');
  });
});

describe('a claim goes out from the address that holds the shares', () => {
  const claims = (wallet: boolean) => {
    const got: ReturnType<typeof useMarketClaim>[] = [];
    const Probe = () => { got.push(useMarketClaim({ wallet })); return null; };
    html(<Probe />);
    return got[0];
  };
  const item = { marketId: 'm', marketAddress: '0x1', claim } as never;

  it('from the wallet: sent by the wallet, never by the account', async () => {
    s.walletClaim.mockResolvedValue({ hash: '0xaa' });
    const c = claims(true);
    expect(c).toMatchObject({ address: WALLET, usingAccount: false, ready: true });
    await c.send(item);
    expect(s.walletClaim).toHaveBeenCalledWith(expect.objectContaining({ account: WALLET }));
    expect(s.accountSend).not.toHaveBeenCalled();
  });

  it('from the account: as before', () => {
    expect(claims(false)).toMatchObject({ address: ACCOUNT, usingAccount: true });
  });
});

describe('the shares of the wallet on the market page', () => {
  const card = () => words(<WalletShares marketId={OLD} marketAddress="0x1" onSell={() => {}} />);

  it('can be sold while the market trades', () => {
    answered(WALLET, { positions: [position(OLD)] });
    expect(card()).toMatch(/Your wallet 0xD2D9…b7Ad holds 10\.00 YES here/);
    expect(card()).toContain('Sell from this wallet');
  });

  it('can be claimed after the result, and not sold', () => {
    answered(WALLET, { positions: [position(OLD, { stage: 'resolved', outcome: 'YES', claim })] });
    expect(card()).toContain('Claim $10.00');
    expect(card()).not.toContain('Sell');
  });

  it('is not there when the wallet holds nothing in this market, or nobody is signed in', () => {
    answered(WALLET, { positions: [position(NEW)] });
    expect(card()).toBe('');
    answered(WALLET, { positions: [position(OLD)] });
    s.account = { status: 'signed-out', address: null, account: null };
    expect(card()).toBe('');
  });
});
