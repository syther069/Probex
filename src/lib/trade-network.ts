import type { Address, Chain } from 'viem';
import { ACCOUNTS_ENABLED } from './account/config';
import { activeArcNetwork } from './arc-network';
import { arcChain } from './contracts';
import { ARCSIGNAL_V2_1_FACTORY_ADDRESS, ARCSIGNAL_V2_1_ROUTER_ADDRESS } from './contracts-v2_1';
import { buildNetwork } from './network-selection';
import { getNetwork, pagesOpen, type MarketContracts, type NetworkId } from './networks';

/**
 * What a market page, a trade window or a claim needs to know about the network its market is on (mainnet plan PR 13).
 * The build network keeps the values it always used (`arcChain`, the V2.1 router), so testnet does not change. The other
 * network comes from the registry. Safe for the browser.
 */
export type TradeNetwork = {
  id: NetworkId;
  /** `exchange`: orders are signed and matched (components/exchange); there is no factory and no router. */
  version: MarketContracts['version'] | 'exchange';
  chain: Chain;
  /** The factory that knows which markets are Probex markets. */
  factory: Address | null;
  router: Address | null;
  /** The exchange the mainnet pages sign for and send to. Null while the network is closed, whatever its address is. */
  exchange: Address | null;
  usdc: Address;
  explorer: string;
  testnet: boolean;
  /** A private chain on this computer with test data. Never in a production build. */
  local: boolean;
  /** Every write checks this. In prelaunch nothing can be bought, sold, claimed or seeded from the site. */
  live: boolean;
  /** Probex passkey accounts: switched on, and only on Arc Testnet until the Circle client for mainnet is checked (PR 5). */
  accounts: boolean;
  /** What the pages say about settlement. */
  settlement: { live: boolean; singleOperator: boolean; arbiterMultisig: boolean };
};

/** The deploy script refuses a mainnet V3 set whose arbiter is not a Safe (script/DeployProbexV3.s.sol). */
const V3_MAINNET_SETTLEMENT = { live: true, singleOperator: false, arbiterMultisig: true };
const envSettlement = () => ({
  live: process.env.NEXT_PUBLIC_V2_SETTLEMENT_LIVE === 'true',
  singleOperator: process.env.NEXT_PUBLIC_V2_SINGLE_OPERATOR === 'true',
  arbiterMultisig: process.env.NEXT_PUBLIC_V2_ARBITER_MULTISIG === 'true',
});

/** One object per network, so it is safe in hook dependencies. */
const cache = new Map<string, TradeNetwork>();

export function tradeNetwork(id: NetworkId): TradeNetwork {
  const key = `${id}:${buildNetwork()}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const config = getNetwork(id);
  const { chain, markets, explorer, testnet, circleClientPath, source, local } = config;
  const onExchange = source === 'exchange';
  const isBuild = id === buildNetwork();
  const value: TradeNetwork = {
    id, version: onExchange ? 'exchange' : markets.version, chain: isBuild ? arcChain : chain,
    factory: onExchange ? null : markets.version === 'v3' ? markets.factory : ARCSIGNAL_V2_1_FACTORY_ADDRESS,
    router: onExchange ? null : markets.version === 'v3' ? markets.router : ARCSIGNAL_V2_1_ROUTER_ADDRESS,
    exchange: onExchange && pagesOpen(config) ? config.exchange : null, usdc: config.usdc,
    explorer: isBuild ? activeArcNetwork.explorer : explorer,
    testnet, local, live: pagesOpen(config), accounts: ACCOUNTS_ENABLED && circleClientPath !== null,
    // Said in the most careful way until the wallets of the exchange are set up: one team decides a dispute.
    settlement: onExchange ? { live: true, singleOperator: false, arbiterMultisig: false } : markets.version === 'v3' && !testnet ? V3_MAINNET_SETTLEMENT : envSettlement(),
  };
  cache.set(key, value);
  return value;
}

/**
 * The network the wallet should be on: the trade network once it is live. In prelaunch nothing can be signed on mainnet,
 * so the wallet stays on the build network and is never told it is on the wrong one.
 */
export function walletNetwork(trade: TradeNetwork): TradeNetwork {
  return trade.live ? trade : tradeNetwork(buildNetwork());
}
