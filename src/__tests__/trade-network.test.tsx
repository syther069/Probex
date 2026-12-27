import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const net = vi.hoisted(() => ({ status: 'live' as 'live' | 'prelaunch' }));
vi.mock('@/lib/networks', async (original) => {
  const real = await original<typeof import('@/lib/networks')>();
  const mainnet = () => ({ ...real.NETWORKS.mainnet, status: net.status, source: 'contracts' as const, markets: { ...real.NETWORKS.mainnet.markets, router: '0x00000000000000000000000000000000000000a3' } });
  return {
    ...real,
    NETWORKS: { testnet: real.NETWORKS.testnet, get mainnet() { return mainnet(); } },
    getNetwork: (id: 'testnet' | 'mainnet') => (id === 'mainnet' ? mainnet() : real.NETWORKS.testnet),
  };
});
vi.mock('@/lib/account/config', async (original) => ({ ...await original<object>(), ACCOUNTS_ENABLED: true }));

beforeEach(() => {
  vi.resetModules();
  net.status = 'live';
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
  vi.stubEnv('NEXT_PUBLIC_NETWORK_SWITCH', 'true');
});
afterEach(() => vi.unstubAllEnvs());

describe('tradeNetwork', () => {
  it('keeps the build network on the chain and router it always used', async () => {
    const { tradeNetwork } = await import('@/lib/trade-network');
    const { arcChain } = await import('@/lib/contracts');
    const { ARCSIGNAL_V2_1_ROUTER_ADDRESS } = await import('@/lib/contracts-v2_1');
    const t = tradeNetwork('testnet');
    expect(t.chain).toBe(arcChain);
    expect(t.router).toBe(ARCSIGNAL_V2_1_ROUTER_ADDRESS);
    expect(t).toMatchObject({ version: 'v2_1', testnet: true, live: true, accounts: true });
  });

  it('sends mainnet to chain 5042 and the V3 router, with a connected wallet only', async () => {
    const { tradeNetwork } = await import('@/lib/trade-network');
    const t = tradeNetwork('mainnet');
    expect(t.chain.id).toBe(5042);
    expect(t).toMatchObject({ version: 'v3', router: '0x00000000000000000000000000000000000000a3', testnet: false, live: true, accounts: false });
    expect(t.settlement).toEqual({ live: true, singleOperator: false, arbiterMultisig: true });
    expect(t.explorer).not.toContain('testnet');
  });

  it('keeps the wallet on the build network while mainnet is in prelaunch', async () => {
    net.status = 'prelaunch';
    const { tradeNetwork, walletNetwork } = await import('@/lib/trade-network');
    expect(tradeNetwork('mainnet').live).toBe(false);
    expect(walletNetwork(tradeNetwork('mainnet')).id).toBe('testnet');
  });

  it('a market page is pinned to the network the server rendered, whatever the cookie says', async () => {
    const { MarketNetwork, useTradeNetwork } = await import('@/components/network/TradeNetwork');
    const Probe = () => <b>{useTradeNetwork().chain.id}</b>;
    expect(renderToStaticMarkup(<MarketNetwork id="testnet"><Probe /></MarketNetwork>)).toBe('<b>5042002</b>');
    expect(renderToStaticMarkup(<MarketNetwork id="mainnet"><Probe /></MarketNetwork>)).toBe('<b>5042</b>');
  });
});

describe('the wrong-network banner', () => {
  const banner = async (network: 'testnet' | 'mainnet') => {
    const switchChain = vi.fn();
    vi.doMock('next/navigation', () => ({ usePathname: () => '/markets' }));
    vi.doMock('@/hooks/useWallet', () => ({ useWallet: () => ({ mounted: true, isWrongNetwork: true, switchChain }) }));
    const { NETWORKS } = await import('@/lib/networks');
    vi.doMock('@/components/network/NetworkProvider', () => ({ useNetwork: () => ({ network, config: NETWORKS[network] }) }));
    const { default: NetworkSwitcher } = await import('@/components/wallet/NetworkSwitcher');
    return renderToStaticMarkup(<NetworkSwitcher />);
  };
  afterEach(() => { for (const id of ['next/navigation', '@/hooks/useWallet', '@/components/network/NetworkProvider']) vi.doUnmock(id); });

  it('names the network the visitor chose, not the one the site was built for', async () => {
    expect(await banner('mainnet')).toMatch(/Switch to Arc(?! Testnet)[^.]* to trade/);
    vi.resetModules();
    expect(await banner('testnet')).toContain('Switch to Arc Testnet to trade');
  });

  it('stays quiet while mainnet is in prelaunch', async () => {
    net.status = 'prelaunch';
    expect(await banner('mainnet')).toBe('');
  });
});

describe('API paths and the wallet chains', () => {
  it('adds ?network= only for the network the build is not for, and the API ignores it when the switch is off', async () => {
    const { apiNetwork, networkPath } = await import('@/lib/network-selection');
    expect(networkPath('/api/markets?limit=300', 'testnet')).toBe('/api/markets?limit=300');
    expect(networkPath('/api/markets?limit=300', 'mainnet')).toBe('/api/markets?limit=300&network=mainnet');
    expect(apiNetwork('https://x.test/api/markets?network=mainnet')).toBe('mainnet');
    expect(apiNetwork('https://x.test/api/markets?network=nonsense')).toBe('testnet');
    vi.stubEnv('NEXT_PUBLIC_NETWORK_SWITCH', 'false');
    expect(apiNetwork('https://x.test/api/markets?network=mainnet')).toBe('testnet');
  });

  it('offers the second Arc chain only when the visitor can choose it', async () => {
    const ids = async () => (await import('@/lib/wallet-config')).wagmiConfig.chains.map((c) => c.id);
    expect((await ids()).slice(0, 2)).toEqual([5042002, 5042]);
    vi.resetModules();
    vi.stubEnv('NEXT_PUBLIC_NETWORK_SWITCH', 'false');
    expect(await ids()).not.toContain(5042);
  });
});
