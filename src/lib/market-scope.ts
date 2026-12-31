import { arcChain } from './contracts';
import { ARCSIGNAL_V2_ENABLED } from './contracts-v2';
import { ARCSIGNAL_V2_1_ENABLED } from './contracts-v2_1';
import { getSql } from './db';
import { buildNetwork } from './network-selection';
import { getNetwork, pagesOpen, type MarketContracts, type NetworkId } from './networks';

/**
 * Where a server read gets one network's markets (mainnet plan PR 13): the chain id its rows carry and its database.
 * A V3 network reads only its own database, so mainnet pages can never show a testnet row or fall back to the old
 * contracts. A V2.1 network is always the build network and keeps today's single database.
 */
export type MarketScope = {
  network: NetworkId;
  chainId: number;
  /** `exchange`: markets and orders come from the Rust server (exchange/server.ts). Only AI forecasts come from the database. */
  version: MarketContracts['version'] | 'exchange';
  /** False while the network has no market contracts configured: lists are empty and nothing is read. */
  enabled: boolean;
  /** False in prelaunch: the public pages show the prelaunch panel and no trade is offered. */
  live: boolean;
  /** Opened on use, so a missing database fails the read that needs it. */
  sql: () => ReturnType<typeof getSql>;
};

export function marketScope(network: NetworkId): MarketScope {
  const config = getNetwork(network);
  const { chainId, markets, status, source } = config;
  if (source === 'exchange') {
    // Its markets and orders are on the exchange server. This database holds only what our site adds to them: AI forecasts.
    return { network, chainId, version: 'exchange', enabled: true, live: pagesOpen(config), sql: () => getSql(network) };
  }
  if (markets.version === 'v3') {
    return { network, chainId, version: 'v3', enabled: markets.factory !== null, live: status === 'live', sql: () => getSql(network) };
  }
  return {
    network, chainId: arcChain.id, version: 'v2_1', enabled: ARCSIGNAL_V2_ENABLED || ARCSIGNAL_V2_1_ENABLED,
    live: status === 'live', sql: () => getSql(),
  };
}

/** What a reader of market side data (signals, notes, evidence) needs from a scope. */
export type DataScope = Pick<MarketScope, 'chainId' | 'sql'>;

/** The build network with the single DATABASE_URL: the default for readers that jobs share with the pages. */
export const TODAY_SCOPE: DataScope = { chainId: arcChain.id, sql: () => getSql() };

/** The build network's scope: what every reader used before the network could be chosen per request. */
export const buildScope = (): MarketScope => marketScope(buildNetwork());
