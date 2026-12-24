import type { Abi } from 'viem';
import { arcChain } from '@/lib/contracts';
import { resolveArcRpcUrl } from '@/lib/arc-network';
import {
  ARCSIGNAL_FACTORY_V2_1_ABI,
  ARCSIGNAL_MARKET_V2_1_ABI,
  ARCSIGNAL_V2_1_DEPLOYMENT_BLOCK,
  ARCSIGNAL_V2_1_ENABLED,
  ARCSIGNAL_V2_1_FACTORY_ADDRESS,
  ARCSIGNAL_V2_1_ROUTER_ADDRESS,
  SETTLEMENT_ORACLE_V2_1_ABI,
} from '@/lib/contracts-v2_1';
import { PROBEX_FACTORY_V3_ABI, PROBEX_MARKET_V3_ABI, PROBEX_SETTLEMENT_ORACLE_V3_ABI } from '@/lib/contracts-v3-abis';
import { getSql } from '@/lib/db';
import type { IndexerTarget } from '@/lib/market-indexer';
import { buildNetwork } from '@/lib/network-selection';
import { getNetwork, type NetworkId } from '@/lib/networks';
import { serverRpcUrl } from '@/lib/networks-server';
import { v2IndexSyncIds } from '@/lib/v2-indexer-helpers';

/** What the shared indexer (market-indexer.ts) reads for each contract generation. Null when it is not configured here. */

/** V2.1: the same tables and projection as index-v2, for the V2.1 factory only, with its own cursor (arc-v2.1:<chain>). */
export function v2_1IndexTarget(): IndexerTarget | null {
  if (!ARCSIGNAL_V2_1_ENABLED || !ARCSIGNAL_V2_1_FACTORY_ADDRESS || ARCSIGNAL_V2_1_DEPLOYMENT_BLOCK === null) return null;
  const { v2, v2_1 } = v2IndexSyncIds(BigInt(arcChain.id));
  return {
    label: 'V2.1', chain: arcChain, rpcUrl: resolveArcRpcUrl(), factory: ARCSIGNAL_V2_1_FACTORY_ADDRESS,
    router: ARCSIGNAL_V2_1_ROUTER_ADDRESS, deploymentBlock: ARCSIGNAL_V2_1_DEPLOYMENT_BLOCK, createdEvent: 'MarketCreatedV2_1',
    abis: { factory: ARCSIGNAL_FACTORY_V2_1_ABI as Abi, market: ARCSIGNAL_MARKET_V2_1_ABI as Abi, oracle: SETTLEMENT_ORACLE_V2_1_ABI as Abi },
    syncId: v2_1, otherSyncIds: [v2], sql: () => getSql(),
  };
}

/** V3: the build network's Probex V3 factory, in that network's own database, with its own cursor (arc-v3:<chain>). */
export function v3IndexTarget(): IndexerTarget | null {
  const network = buildNetwork();
  const { chain, markets } = getNetwork(network);
  if (markets.version !== 'v3' || !markets.factory || markets.deploymentBlock === null) return null;
  const { v2, v2_1, v3 } = v2IndexSyncIds(BigInt(chain.id));
  return {
    label: 'V3', chain, rpcUrl: serverRpcUrl(network), factory: markets.factory, router: markets.router,
    deploymentBlock: markets.deploymentBlock, createdEvent: 'MarketCreatedV3',
    abis: { factory: PROBEX_FACTORY_V3_ABI as Abi, market: PROBEX_MARKET_V3_ABI as Abi, oracle: PROBEX_SETTLEMENT_ORACLE_V3_ABI as Abi },
    syncId: v3, otherSyncIds: [v2, v2_1], sql: () => getSql(network),
  };
}

/** The generation a network trades on. The caller has checked that this is the build network (queueMismatch). */
export const indexTarget = (network: NetworkId): IndexerTarget | null =>
  (getNetwork(network).markets.version === 'v3' ? v3IndexTarget() : v2_1IndexTarget());
