import type { Abi } from 'viem';
import { PROBEX_FACTORY_V3_ABI, PROBEX_MARKET_V3_ABI, PROBEX_SETTLEMENT_ORACLE_V3_ABI } from '@/lib/contracts-v3-abis';
import { getSql } from '@/lib/db';
import { syncMarkets, type IndexerTarget } from '@/lib/market-indexer';
import { buildNetwork } from '@/lib/network-selection';
import { getNetwork } from '@/lib/networks';
import { serverRpcUrl } from '@/lib/networks-server';
import { v2IndexSyncIds } from '@/lib/v2-indexer-helpers';

/**
 * V3 indexer (mainnet plan PR 13): the same tables and projection as index-v2_1 for the Probex V3 factory of the build
 * network, in that network's own database, with its own cursor (arc-v3:<chain>). It only reads the chain, so it also runs
 * while mainnet is in prelaunch. Skips until the network's market version is v3 and its factory and start block are set.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

function target(): IndexerTarget | null {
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

const sync = (request: Request) => syncMarkets(request, target(), 'The V3 market contracts are not configured on this network');
export async function GET(request: Request) { return sync(request); }
export async function POST(request: Request) { return sync(request); }
