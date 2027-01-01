import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildNetworkRegistry,
  firstPresent,
  isNetworkId,
  MAINNET_LIMITS_USDC, MAINNET_MOST_USDC,
  NETWORK_IDS,
  OLD_MAINNET_V2_FACTORY,
  type PublicNetworkEnv,
} from '@/lib/networks';
import { networkEnv } from '@/lib/networks-server';
import { CHAINLINK_ARC_MAINNET_FEEDS } from '@/lib/price-cross-check';

const FACTORY = '0x1111111111111111111111111111111111111111';
const ROUTER = '0x2222222222222222222222222222222222222222';

function env(partial: Partial<PublicNetworkEnv> = {}): PublicNetworkEnv {
  return { activeNetwork: 'testnet', ...partial };
}

describe('network registry', () => {
  it('lists exactly testnet and mainnet', () => {
    expect(NETWORK_IDS).toEqual(['testnet', 'mainnet']);
    expect(isNetworkId('testnet')).toBe(true);
    expect(isNetworkId('mainnet')).toBe(true);
    expect(isNetworkId('Mainnet')).toBe(false);
    expect(isNetworkId(undefined)).toBe(false);
  });

  it('holds the fixed chain facts for each network', () => {
    const r = buildNetworkRegistry(env());
    expect(r.testnet.chainId).toBe(5042002);
    expect(r.mainnet.chainId).toBe(5042);
    expect(r.testnet.explorer).toBe('https://explorer.testnet.arc.io');
    expect(r.mainnet.explorer).toBe('https://explorer.arc.io');
    expect(r.testnet.usdc).toBe('0x3600000000000000000000000000000000000000');
    expect(r.mainnet.usdc).toBe('0x3600000000000000000000000000000000000000');
    expect(r.mainnet.cctpTokenMessenger).toBe('0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d');
    expect(r.testnet.chain.id).toBe(5042002);
    expect(r.mainnet.chain.id).toBe(5042);
    expect(r.mainnet.chain.blockExplorers?.default.url).toBe('https://explorer.arc.io');
  });

  it('has the open exchange with the limits of its record, and testnet live', () => {
    const r = buildNetworkRegistry(env({ activeNetwork: 'mainnet' }));
    expect(r.testnet.status).toBe('live');
    expect(r.mainnet).toMatchObject({ status: 'live', source: 'exchange', local: false });
    const record = JSON.parse(readFileSync('deployments/arc-5042-exchange-opening.json', 'utf8'));
    expect([record.chainId, record.exchange]).toEqual([r.mainnet.chainId, r.mainnet.exchange]);
    const { order, market, total } = MAINNET_LIMITS_USDC;
    expect(record.firstLimitsUsdc).toBe(`${order} / ${market} / ${total}`);
    expect(record.permanentLimitsUsdc).toBe(`${MAINNET_MOST_USDC.order} / ${MAINNET_MOST_USDC.market} / ${MAINNET_MOST_USDC.total}`);
  });

  it('uses the Circle client path only where it is verified', () => {
    const r = buildNetworkRegistry(env());
    expect(r.testnet.circleClientPath).toBe('arcTestnet');
    expect(r.mainnet.circleClientPath).toBeNull();
  });

  it('takes Chainlink feeds from price-cross-check for mainnet only', () => {
    const r = buildNetworkRegistry(env());
    expect(r.mainnet.chainlinkFeeds).toBe(CHAINLINK_ARC_MAINNET_FEEDS);
    expect(r.testnet.chainlinkFeeds).toEqual({});
  });

  it('reads suffixed market contract names per network', () => {
    const r = buildNetworkRegistry(env({
      marketFactoryMainnet: FACTORY,
      marketRouterMainnet: ROUTER,
      marketDeploymentBlockMainnet: '123',
    }));
    expect(r.mainnet.markets).toEqual({ version: 'v3', factory: FACTORY, router: ROUTER, deploymentBlock: 123n });
    expect(r.testnet.markets).toEqual({ version: 'v2_1', factory: null, router: null, deploymentBlock: null });
  });

  it('never fills mainnet from unsuffixed names, even when mainnet is the active network', () => {
    const r = buildNetworkRegistry(env({
      activeNetwork: 'mainnet',
      legacyV2_1Factory: FACTORY,
      legacyV2_1Router: ROUTER,
      legacyV2_1DeploymentBlock: '5',
      legacyRpcUrl: 'https://example.invalid/rpc',
    }));
    expect(r.mainnet.markets.factory).toBeNull();
    expect(r.mainnet.markets.router).toBeNull();
    expect(r.mainnet.markets.deploymentBlock).toBeNull();
    expect(r.mainnet.rpcUrl).toBe('https://rpc.mainnet.arc.io');
  });

  it('fills testnet from unsuffixed names only while testnet is the active network', () => {
    const legacy = {
      legacyV2_1Factory: FACTORY,
      legacyV2_1Router: ROUTER,
      legacyV2_1DeploymentBlock: '7',
      legacyRpcUrl: 'https://example.invalid/rpc',
    };
    const active = buildNetworkRegistry(env({ activeNetwork: 'testnet', ...legacy }));
    expect(active.testnet.markets).toEqual({ version: 'v2_1', factory: FACTORY, router: ROUTER, deploymentBlock: 7n });
    expect(active.testnet.rpcUrl).toBe('https://example.invalid/rpc');

    const inactive = buildNetworkRegistry(env({ activeNetwork: 'mainnet', ...legacy }));
    expect(inactive.testnet.markets.factory).toBeNull();
    expect(inactive.testnet.rpcUrl).toBe('https://rpc.testnet.arc.io');
  });

  it('prefers the suffixed name over the unsuffixed one', () => {
    const r = buildNetworkRegistry(env({
      legacyV2_1Factory: FACTORY,
      marketFactoryTestnet: ROUTER,
      legacyRpcUrl: 'https://legacy.invalid',
      rpcUrlTestnet: 'https://suffixed.invalid',
    }));
    expect(r.testnet.markets.factory).toBe(ROUTER);
    expect(r.testnet.rpcUrl).toBe('https://suffixed.invalid');
  });

  it('refuses the old mainnet V2 factory address as a mainnet market factory', () => {
    expect(OLD_MAINNET_V2_FACTORY.toLowerCase()).toBe('0x46f34037823ff79a7dca49e0c219eb95a4d9a6b2');
    const r = buildNetworkRegistry(env({ marketFactoryMainnet: OLD_MAINNET_V2_FACTORY.toUpperCase().replace('0X', '0x') }));
    expect(r.mainnet.markets.factory).toBeNull();
  });

  it('refuses every testnet V2.1 market address in the mainnet fields', () => {
    const manifest = JSON.parse(readFileSync(join(process.cwd(), 'deployments/arc-5042002-v2_1.json'), 'utf8'));
    for (const addr of [manifest.contracts.factory, manifest.contracts.router] as string[]) {
      const r = buildNetworkRegistry(env({ marketFactoryMainnet: addr, marketRouterMainnet: addr.toLowerCase() }));
      expect(r.mainnet.markets.factory).toBeNull();
      expect(r.mainnet.markets.router).toBeNull();
    }
  });

  it('skips a blank first legacy RPC name', () => {
    const r = buildNetworkRegistry(env({ legacyRpcUrl: '  ' }));
    expect(r.testnet.rpcUrl).toBe('https://rpc.testnet.arc.io');
    expect(firstPresent('', '  ', 'https://b.invalid')).toBe('https://b.invalid');
    expect(firstPresent('', undefined)).toBeUndefined();
  });

  it('ignores malformed addresses and blocks', () => {
    const r = buildNetworkRegistry(env({
      marketFactoryTestnet: '0x123',
      marketRouterTestnet: 'not an address',
      marketDeploymentBlockTestnet: '-4',
    }));
    expect(r.testnet.markets).toEqual({ version: 'v2_1', factory: null, router: null, deploymentBlock: null });
  });
});

describe('networkEnv (server)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('reads the suffixed name', () => {
    vi.stubEnv('DATABASE_URL_MAINNET', 'postgres://main');
    vi.stubEnv('DATABASE_URL_TESTNET', 'postgres://test');
    expect(networkEnv('DATABASE_URL', 'mainnet')).toBe('postgres://main');
    expect(networkEnv('DATABASE_URL', 'testnet')).toBe('postgres://test');
  });

  it('never falls back to the unsuffixed name for mainnet', () => {
    vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'mainnet');
    vi.stubEnv('RESOLVER_PRIVATE_KEY', 'legacy');
    vi.stubEnv('RESOLVER_PRIVATE_KEY_MAINNET', '');
    expect(networkEnv('RESOLVER_PRIVATE_KEY', 'mainnet')).toBeUndefined();
  });

  it('falls back to the unsuffixed name for testnet only while testnet is active', () => {
    vi.stubEnv('DATABASE_URL', 'postgres://legacy');
    vi.stubEnv('DATABASE_URL_TESTNET', '');
    vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
    expect(networkEnv('DATABASE_URL', 'testnet')).toBe('postgres://legacy');
    vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'mainnet');
    expect(networkEnv('DATABASE_URL', 'testnet')).toBeUndefined();
  });

  it('treats blank values as unset', () => {
    vi.stubEnv('DATABASE_URL_TESTNET', '   ');
    vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'mainnet');
    expect(networkEnv('DATABASE_URL', 'testnet')).toBeUndefined();
  });
});
