import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DISABLED_ACCOUNT, type ProbexAccountApi } from '@/lib/account/useProbexAccount';

const h = vi.hoisted(() => ({ enabled: false, account: null as unknown }));

vi.mock('@/lib/account/config', () => ({
  get ACCOUNTS_ENABLED() { return h.enabled; },
  ACCOUNT_CHAIN_ID: 5042002,
}));
vi.mock('@/lib/account/useProbexAccount', async (orig) => ({
  ...(await orig<typeof import('@/lib/account/useProbexAccount')>()),
  useProbexAccount: () => h.account,
}));
vi.mock('@/components/layout/TradingDesign', () => ({ tradingDesign: '', useTradingDialog: () => ({ current: null }) }));
vi.mock('@/components/wallet/WalletModal', () => ({ default: () => null }));
vi.mock('@/hooks/useFundUSDCModalLoader', () => ({ useFundUSDCModalLoader: () => ({ FundUSDCModal: null, loadFundUSDCModal: async () => null }) }));
vi.mock('@/hooks/useWallet', () => ({
  useWallet: () => ({
    mounted: true, address: undefined, isConnected: false, isWrongNetwork: false, shortAddress: null,
    balance: undefined, disconnect: () => {}, switchChain: () => {}, connectStatus: 'idle',
  }),
}));

import ConnectWalletButton from '@/components/wallet/ConnectWalletButton';

const ADDRESS = '0x1234567890123456789012345678901234567890' as const;
const ACCT = { address: ADDRESS, owner: 'passkey' as const, ownerAddress: null, handle: {} };
const api = (over: Partial<ProbexAccountApi>): ProbexAccountApi => ({ ...DISABLED_ACCOUNT, ...over });
const render = () => renderToStaticMarkup(<ConnectWalletButton />);

describe('header account button', () => {
  beforeEach(() => { h.enabled = true; h.account = api({}); });

  it('flag off renders the existing wallet button', () => {
    h.enabled = false;
    const html = render();
    expect(html).toContain('Connect wallet');
    expect(html).not.toContain('Sign in');
  });

  it('signed out shows Sign in', () => {
    expect(render()).toContain('Sign in');
  });

  it('signed in shows the USDC balance', () => {
    h.account = api({ status: 'signed-in', account: ACCT, address: ADDRESS, balance: 12_340_000n });
    expect(render()).toContain('12.34 USDC');
  });

  it('signed in before the first balance read does not show a number', () => {
    h.account = api({ status: 'signed-in', account: ACCT, address: ADDRESS, balance: null });
    expect(render()).not.toContain('NaN');
  });

  it('read-only shows Reconnect wallet', () => {
    h.account = api({ status: 'read-only', address: ADDRESS, balance: 1_000_000n });
    expect(render()).toContain('Reconnect wallet');
  });
});
