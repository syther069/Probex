import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const WALLET = '0xD2D9e18483eCF90b799Ce31C5bbAcb28aC8fb7Ad';
const s = vi.hoisted(() => ({ wallet: undefined as string | undefined, account: null as string | null, trade: { id: 'testnet', version: 'v2_1', accounts: false } }));
vi.mock('wagmi', () => ({ useAccount: () => ({ address: s.wallet }) }));
vi.mock('@/components/network/TradeNetwork', () => ({ useTradeNetwork: () => s.trade, useWalletNetwork: () => s.trade }));
vi.mock('@/lib/account/useProbexAccount', () => ({ useProbexAccount: () => ({ address: s.account }) }));
const { useUnclaimedWinnings } = await import('@/hooks/useUnclaimedWinnings');

const claim = { kind: 'winning', payoutRaw: '5', amountRaw: '5', yesRaw: '0', noRaw: '0' };
const pool = (over: object = {}) => ({ marketId: 'p', side: 0, claimed: false, isResolved: true, userWon: true, ...over });
let client: QueryClient;
/** What the Portfolio page has loaded for this wallet: the badge must read the same. */
const loaded = (positions: object[], pools: object[] = [], wallet = WALLET) => {
  client.setQueryData(['portfolio', s.trade.id, wallet.toLowerCase()], { enabled: true, source: 'arc-chain', complete: true, positions, history: [], unsaved: [] });
  client.setQueryData(['older-pools', wallet.toLowerCase()], pools);
};
const Badge = () => <>{useUnclaimedWinnings()}</>;
const count = () => Number(renderToStaticMarkup(<QueryClientProvider client={client}><Badge /></QueryClientProvider>));

beforeEach(() => { client = new QueryClient(); s.wallet = WALLET; s.account = null; s.trade = { id: 'testnet', version: 'v2_1', accounts: false }; });

describe('the number on the Portfolio menu item', () => {
  it('counts the wins and refunds the Portfolio offers, and no lost or open market', () => {
    loaded([{ claim }, { claim: { ...claim, kind: 'voided' } }, { claim: null }]);
    expect(count()).toBe(2);
  });
  it('adds what older pool markets still pay', () => {
    loaded([{ claim }], [pool(), pool({ claimed: true }), pool({ userWon: false }), pool({ userWon: null, refundable: true }), pool({ isResolved: false })]);
    expect(count()).toBe(3);
  });
  it('is zero before anything is loaded and without a wallet', () => {
    expect(count()).toBe(0);
    loaded([{ claim }]); s.wallet = undefined; expect(count()).toBe(0);
  });
  it('adds up the Probex account and the wallet that signed in to it', () => {
    const account = '0x1111111111111111111111111111111111111111';
    loaded([{ claim }]); loaded([{ claim }, { claim }], [], account);
    s.trade = { ...s.trade, accounts: true }; s.account = account;
    expect(count()).toBe(3);
    s.wallet = undefined; expect(count()).toBe(2);
  });
  it('leaves the first version\'s pools out on V3, which never had any', () => {
    s.trade = { id: 'mainnet', version: 'v3', accounts: false };
    loaded([{ claim }], [pool()]);
    expect(count()).toBe(1);
  });
});
