/**
 * Probex network registry: one config per Arc network (mainnet plan 5.1, docs/plans/2026-12-20-probex-mainnet-plan.md).
 *
 * Rules:
 * - Env names carry a network suffix (`_TESTNET` / `_MAINNET`).
 * - Mainnet never falls back to an unsuffixed name.
 * - Testnet falls back to today's unsuffixed names only while testnet is the build's active network
 *   (`NEXT_PUBLIC_ARC_NETWORK`), so the current testnet deployment keeps working before the suffixed names are set.
 * - The status of mainnet is fixed in code: opening or closing it is a code change, not an env change. While it is open, the pages
 *   still show it only with NEXT_PUBLIC_NETWORK_SWITCH=true (network-selection.ts).
 *
 * This module is safe for the browser: it reads only `NEXT_PUBLIC_*` names, each written literally so Next.js can
 * inline it (node_modules/next/dist/docs/app/guides/environment-variables.md: dynamic lookups are not inlined).
 * Server-only values (database URLs, keys) are read with `networkEnv` in networks-server.ts.
 *
 * Pages and trades read it through market-scope.ts (server) and trade-network.ts (browser). The old exports in
 * arc-network.ts and contracts.ts still describe the build network.
 */
import { defineChain, type Chain } from 'viem';
import { arc as viemArc, arcTestnet as viemArcTestnet } from 'viem/chains';
import { ARC_NETWORKS, resolveArcNetworkId, type ArcNetworkId } from './arc-network';
import { exchangeLocal, LOCAL_CHAIN } from './exchange/local';
import { CHAINLINK_ARC_MAINNET_FEEDS } from './price-cross-check';

export type NetworkId = ArcNetworkId;
export const NETWORK_IDS = ['testnet', 'mainnet'] as const satisfies readonly NetworkId[];

export function isNetworkId(value: unknown): value is NetworkId {
  return value === 'testnet' || value === 'mainnet';
}

/** `live`: trading and jobs may run. `prelaunch`: closed, the pages only say so. */
export type NetworkStatus = 'live' | 'prelaunch';

/**
 * The factory address of the old Arc mainnet V2 deployment. The testnet V2.1 factory has the same address, so a
 * testnet value copied into a mainnet name would point at the unused V2 contract. It is never a valid mainnet
 * market factory (plan finding C8).
 */
export const OLD_MAINNET_V2_FACTORY = '0x46f34037823fF79a7dcA49E0C219eb95a4d9A6B2' as const;

/**
 * Market addresses that are never valid on mainnet: the testnet V2.1 factory and router
 * (deployments/arc-5042002-v2_1.json). The same deployer made the old mainnet V2 set at the same nonces, so these
 * addresses exist, or can exist, on mainnet too.
 */
const REFUSED_MAINNET_MARKET_ADDRESSES = new Set([
  OLD_MAINNET_V2_FACTORY.toLowerCase(),
  '0xbb8422502be9160c77afd72a865c4790a0c1eb44',
]);

/**
 * The exchange contract on Arc mainnet: "exchange" in deployments/arc-5042-exchange-opening.json. It is set by a reviewed change of
 * this line: never by a setting, and never by an answer of the exchange server. Null means closed: nothing can be signed or sent.
 */
export const MAINNET_EXCHANGE: `0x${string}` | null = '0x455C493621c1e1F787Ff966cC77b13bB052067a4';

/**
 * The limits the exchange above started with, in whole USDC. They stand in where the ones of now are not read from Arc
 * (exchange/limits.ts). After a raise, which takes 2 days, change this line too.
 */
export const MAINNET_LIMITS_USDC = { order: 50, market: 100, total: 250 } as const;
/** The permanent limits of the same contract (the same record). Nobody can ever raise the ones above beyond these. */
export const MAINNET_MOST_USDC = { order: 100, market: 250, total: 1_000 } as const;

export type MarketContracts = {
  /** Contract generation: testnet runs V2.1 today; mainnet gets a fresh V3 set (plan 6.5). */
  version: 'v2_1' | 'v3';
  factory: `0x${string}` | null;
  router: `0x${string}` | null;
  deploymentBlock: bigint | null;
};

export type NetworkConfig = {
  id: NetworkId;
  chainId: number;
  name: string;
  chain: Chain;
  /** Browser RPC. Server code may use a private RPC from networks-server.ts. */
  rpcUrl: string;
  explorer: string;
  usdc: `0x${string}`;
  cctpTokenMessenger: `0x${string}`;
  markets: MarketContracts;
  /** Path segment of the Circle Modular Wallets client URL; null where it is not verified yet. */
  circleClientPath: string | null;
  /** Chainlink price feeds on this chain, by symbol. */
  chainlinkFeeds: Readonly<Record<string, `0x${string}`>>;
  status: NetworkStatus;
  /**
   * Where the public pages get markets from: the contracts and the index, or the exchange (the Rust server in `mainnet/`).
   * `markets` still names the V3 contracts of mainnet for the console, which no page shows.
   */
  source: 'contracts' | 'exchange';
  /** The exchange every order is signed for and every call is sent to. Null where there is none. */
  exchange: `0x${string}` | null;
  /** A private chain on this computer stands in for this network (exchange/local.ts). Never in a production build. */
  local: boolean;
  testnet: boolean;
};

/** Whether the pages show this network. A local copy opens the pages only: `status` stays as it is for the console and the jobs. */
export const pagesOpen = (config: Pick<NetworkConfig, 'status' | 'local'>): boolean => config.status === 'live' || config.local;

/** The raw `NEXT_PUBLIC_*` values the registry is built from. */
export type PublicNetworkEnv = {
  activeNetwork: NetworkId;
  rpcUrlTestnet?: string;
  rpcUrlMainnet?: string;
  marketFactoryTestnet?: string;
  marketFactoryMainnet?: string;
  marketRouterTestnet?: string;
  marketRouterMainnet?: string;
  marketDeploymentBlockTestnet?: string;
  marketDeploymentBlockMainnet?: string;
  /** Today's unsuffixed names, used for testnet only and only while testnet is active. */
  legacyRpcUrl?: string;
  legacyV2_1Factory?: string;
  legacyV2_1Router?: string;
  legacyV2_1DeploymentBlock?: string;
  exchangeLocal?: boolean;
};

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

function present(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/** The first value that is set and not blank. */
export function firstPresent(...values: (string | undefined)[]): string | undefined {
  for (const value of values) {
    const v = present(value);
    if (v) return v;
  }
  return undefined;
}

function address(value: string | undefined): `0x${string}` | null {
  const v = present(value);
  return v && ADDRESS.test(v) ? v as `0x${string}` : null;
}

function mainnetMarketAddress(value: string | undefined): `0x${string}` | null {
  const a = address(value);
  return a && REFUSED_MAINNET_MARKET_ADDRESSES.has(a.toLowerCase()) ? null : a;
}

function block(value: string | undefined): bigint | null {
  const v = present(value);
  return v && /^\d+$/.test(v) ? BigInt(v) : null;
}

function arcChain(base: Chain, id: NetworkId, rpcUrl: string, facts: { chainId: number; name: string; explorer: string; testnet: boolean } = ARC_NETWORKS[id]): Chain {
  return defineChain({
    ...base,
    id: facts.chainId,
    name: facts.name,
    rpcUrls: { default: { http: [rpcUrl] }, public: { http: [rpcUrl] } },
    blockExplorers: { default: { name: 'Arc Explorer', url: facts.explorer } },
    contracts: { multicall3: { address: '0xca11bde05977b3631167028862be2a173976ca11' } },
    testnet: facts.testnet,
  });
}

export function buildNetworkRegistry(env: PublicNetworkEnv): Record<NetworkId, NetworkConfig> {
  const testnetActive = env.activeNetwork === 'testnet';
  const legacy = (value: string | undefined) => (testnetActive ? value : undefined);

  const testnetRpc = present(env.rpcUrlTestnet) ?? present(legacy(env.legacyRpcUrl)) ?? ARC_NETWORKS.testnet.rpcUrl;
  const local = env.exchangeLocal === true;
  const mainnet = local ? { ...ARC_NETWORKS.mainnet, chainId: LOCAL_CHAIN.id, name: LOCAL_CHAIN.name } : ARC_NETWORKS.mainnet;
  const mainnetRpc = local ? LOCAL_CHAIN.rpcUrl : present(env.rpcUrlMainnet) ?? ARC_NETWORKS.mainnet.rpcUrl;

  return {
    testnet: {
      id: 'testnet',
      chainId: ARC_NETWORKS.testnet.chainId,
      name: ARC_NETWORKS.testnet.name,
      chain: arcChain(viemArcTestnet, 'testnet', testnetRpc),
      rpcUrl: testnetRpc,
      explorer: ARC_NETWORKS.testnet.explorer,
      usdc: ARC_NETWORKS.testnet.usdc,
      cctpTokenMessenger: ARC_NETWORKS.testnet.cctpTokenMessenger,
      markets: {
        version: 'v2_1',
        factory: address(present(env.marketFactoryTestnet) ?? legacy(env.legacyV2_1Factory)),
        router: address(present(env.marketRouterTestnet) ?? legacy(env.legacyV2_1Router)),
        deploymentBlock: block(present(env.marketDeploymentBlockTestnet) ?? legacy(env.legacyV2_1DeploymentBlock)),
      },
      circleClientPath: 'arcTestnet',
      chainlinkFeeds: {},
      status: 'live',
      source: 'contracts',
      exchange: null,
      local: false,
      testnet: true,
    },
    mainnet: {
      id: 'mainnet',
      chainId: mainnet.chainId,
      name: mainnet.name,
      chain: arcChain(viemArc, 'mainnet', mainnetRpc, mainnet),
      rpcUrl: mainnetRpc,
      explorer: ARC_NETWORKS.mainnet.explorer,
      usdc: ARC_NETWORKS.mainnet.usdc,
      cctpTokenMessenger: ARC_NETWORKS.mainnet.cctpTokenMessenger,
      markets: {
        version: 'v3',
        factory: mainnetMarketAddress(env.marketFactoryMainnet),
        router: mainnetMarketAddress(env.marketRouterMainnet),
        deploymentBlock: block(env.marketDeploymentBlockMainnet),
      },
      // Circle lists Modular Wallets for Arc mainnet, but the client path is not verified yet (plan 5.5).
      circleClientPath: null,
      chainlinkFeeds: CHAINLINK_ARC_MAINNET_FEEDS,
      status: 'live',
      source: 'exchange',
      exchange: local ? LOCAL_CHAIN.exchange : MAINNET_EXCHANGE,
      local,
      testnet: false,
    },
  };
}

/** Every value written literally so Next.js inlines it into the browser bundle. */
function readPublicNetworkEnv(): PublicNetworkEnv {
  return {
    activeNetwork: resolveArcNetworkId(process.env.NEXT_PUBLIC_ARC_NETWORK || 'mainnet'),
    rpcUrlTestnet: process.env.NEXT_PUBLIC_ARC_RPC_URL_TESTNET,
    rpcUrlMainnet: process.env.NEXT_PUBLIC_ARC_RPC_URL_MAINNET,
    marketFactoryTestnet: process.env.NEXT_PUBLIC_MARKET_FACTORY_ADDRESS_TESTNET,
    marketFactoryMainnet: process.env.NEXT_PUBLIC_MARKET_FACTORY_ADDRESS_MAINNET,
    marketRouterTestnet: process.env.NEXT_PUBLIC_MARKET_ROUTER_ADDRESS_TESTNET,
    marketRouterMainnet: process.env.NEXT_PUBLIC_MARKET_ROUTER_ADDRESS_MAINNET,
    marketDeploymentBlockTestnet: process.env.NEXT_PUBLIC_MARKET_DEPLOYMENT_BLOCK_TESTNET,
    marketDeploymentBlockMainnet: process.env.NEXT_PUBLIC_MARKET_DEPLOYMENT_BLOCK_MAINNET,
    legacyRpcUrl: firstPresent(process.env.NEXT_PUBLIC_ARC_RPC_URL, process.env.NEXT_PUBLIC_ARC_TESTNET_RPC_URL),
    legacyV2_1Factory: process.env.NEXT_PUBLIC_ARCSIGNAL_V2_1_FACTORY_ADDRESS,
    legacyV2_1Router: process.env.NEXT_PUBLIC_ARCSIGNAL_V2_1_ROUTER_ADDRESS,
    legacyV2_1DeploymentBlock: process.env.NEXT_PUBLIC_ARCSIGNAL_V2_1_DEPLOYMENT_BLOCK,
    exchangeLocal: exchangeLocal(),
  };
}

export const NETWORKS: Readonly<Record<NetworkId, NetworkConfig>> = buildNetworkRegistry(readPublicNetworkEnv());

export function getNetwork(id: NetworkId): NetworkConfig {
  return NETWORKS[id];
}
