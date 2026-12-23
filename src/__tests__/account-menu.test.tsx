import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DISABLED_ACCOUNT, type ProbexAccountApi } from '@/lib/account/useProbexAccount';

const h = vi.hoisted(() => ({ enabled: false, account: null as unknown, network: 'testnet' as 'testnet' | 'mainnet' }));

vi.mock('@/lib/arc-network', async (orig) => ({
  ...(await orig<typeof import('@/lib/arc-network')>()),
  get activeArcNetworkId() { return h.network; },
}));

vi.mock('@/lib/account/config', () => ({
  get ACCOUNTS_ENABLED() { return h.enabled; },
  ACCOUNT_CHAIN_ID: 5042002,
}));
vi.mock('@/lib/account/useProbexAccount', async (orig) => ({
  ...(await orig<typeof import('@/lib/account/useProbexAccount')>()),
  useProbexAccount: () => h.account,
}));
// Where accounts work is decided in trade-network.ts (trade-network.test.tsx).
vi.mock('@/components/network/TradeNetwork', () => ({
  useWalletNetwork: () => ({ id: 'testnet', testnet: true, accounts: h.enabled, chain: { id: 5042002, name: 'Arc Testnet' } }),
}));
vi.mock('@/components/wallet/WalletModal', () => ({ default: () => null }));
vi.mock('@/hooks/useFundUSDCModalLoader', () => ({ useFundUSDCModalLoader: () => ({ FundUSDCModal: null, loadFundUSDCModal: async () => null }) }));
vi.mock('@/hooks/useWallet', () => ({
  useWallet: () => ({
    mounted: true, address: undefined, isConnected: false, isWrongNetwork: false, shortAddress: null,
    balance: undefined, disconnect: () => {}, switchChain: () => {}, connectStatus: 'idle',
  }),
}));

import ConnectWalletButton from '@/components/wallet/ConnectWalletButton';
import { AccountMenuPanel } from '@/components/account/AccountMenu';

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

  it('signed in shows the balance as test USDC on testnet and USDC on mainnet', () => {
    h.account = api({ status: 'signed-in', account: ACCT, address: ADDRESS, balance: 12_340_000n });
    expect(render()).toContain('12.34 test USDC');
    h.network = 'mainnet';
    expect(render()).toContain('12.34 USDC');
    expect(render()).not.toContain('test USDC');
    h.network = 'testnet';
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

describe('account menu panel', () => {
  const panel = (balance: bigint | null) => renderToStaticMarkup(
    <AccountMenuPanel
      address={ADDRESS}
      signedInWith="Signed in with passkey"
      balance={balance}
      copied={false}
      onCopy={() => {}}
      onDeposit={() => {}}
      onWithdraw={() => {}}
      onSignOut={() => {}}
      onNavigate={() => {}}
    />,
  );

  it('offers deposit, withdraw, profile, theme and sign out, and shows the full address', () => {
    const html = panel(12_340_000n);
    for (const label of ['Deposit', 'Withdraw', 'Your profile', 'Sign out']) expect(html).toContain(label);
    expect(html).toContain('href="/profile"');
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain(ADDRESS);
    expect(html).toContain('Copy address');
  });

  it('labels the balance as test USDC on testnet and plain USDC on mainnet', () => {
    h.network = 'testnet';
    expect(panel(12_340_000n)).toContain('$12.34 test USDC');
    h.network = 'mainnet';
    const html = panel(12_340_000n);
    expect(html).toContain('$12.34 USDC');
    expect(html).not.toContain('test USDC');
    h.network = 'testnet';
  });

  it('shows a dash, not a number, before the first balance read', () => {
    const html = panel(null);
    expect(html).toContain('—');
    expect(html).not.toContain('NaN');
  });
});
