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
import { getSql } from '@/lib/db';
import { syncMarkets, type IndexerTarget } from '@/lib/market-indexer';
import { v2IndexSyncIds } from '@/lib/v2-indexer-helpers';

/**
 * V2.1 indexer (rebuild plan Phase 4). Same tables and projection as index-v2, for the V2.1 factory only, with its
 * own cursor (arc-v2.1:<chain>). Its markets are the rows with a trading cutoff; index-v2 skips them. Needs
 * migration 013 (trading_cutoff, closed_early_at) and NEXT_PUBLIC_ENABLE_V2_1.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

function target(): IndexerTarget | null {
  if (!ARCSIGNAL_V2_1_ENABLED || !ARCSIGNAL_V2_1_FACTORY_ADDRESS || ARCSIGNAL_V2_1_DEPLOYMENT_BLOCK === null) return null;
  const { v2, v2_1 } = v2IndexSyncIds(BigInt(arcChain.id));
  return {
    label: 'V2.1', chain: arcChain, rpcUrl: resolveArcRpcUrl(), factory: ARCSIGNAL_V2_1_FACTORY_ADDRESS,
    router: ARCSIGNAL_V2_1_ROUTER_ADDRESS, deploymentBlock: ARCSIGNAL_V2_1_DEPLOYMENT_BLOCK, createdEvent: 'MarketCreatedV2_1',
    abis: { factory: ARCSIGNAL_FACTORY_V2_1_ABI as Abi, market: ARCSIGNAL_MARKET_V2_1_ABI as Abi, oracle: SETTLEMENT_ORACLE_V2_1_ABI as Abi },
    syncId: v2_1, otherSyncIds: [v2], sql: () => getSql(),
  };
}

const sync = (request: Request) => syncMarkets(request, target(), 'Probex V2.1 is not deployed/configured or not enabled');
export async function GET(request: Request) { return sync(request); }
export async function POST(request: Request) { return sync(request); }
