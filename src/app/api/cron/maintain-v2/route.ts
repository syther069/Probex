import { NextResponse } from 'next/server';
import { getNetwork } from '@/lib/networks';
import { createPublicClient, createWalletClient, http, type Address, type Hash } from 'viem';
import { authorizeCronRequest, cronSigner } from '@/lib/cron-auth';
import { arcChain } from '@/lib/contracts';
import { resolveArcRpcUrl } from '@/lib/arc-network';
import {
  ARCSIGNAL_FACTORY_V2_ABI,
  ARCSIGNAL_V2_ENABLED,
  ARCSIGNAL_V2_FACTORY_ADDRESS,
} from '@/lib/contracts-v2';
import { getSql } from '@/lib/db';
import { ARCSIGNAL_FACTORY_V2_1_ABI, ARCSIGNAL_V2_1_ENABLED, ARCSIGNAL_V2_1_FACTORY_ADDRESS } from '@/lib/contracts-v2_1';
import { planMaintenance, type MaintenanceRow } from '@/lib/v2-maintenance-plan';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

const RPC_URL = resolveArcRpcUrl();

type MaintenanceMarket = {
  market_id: string;
  market_address: string;
  market_state: 'OPEN' | 'CLOSED' | 'RESOLVED' | 'VOIDED';
  oracle_state: 'NONE' | 'REQUESTED' | 'PROPOSED' | 'DISPUTED' | 'SETTLED';
  close_time: string;
  liveness: string;
  void_after: string;
  resolution_requested_at: string | null;
  trading_cutoff: string | null;
  closed_early_at: string | null;
};

type FactoryFunction = 'batchSyncState' | 'batchCloseEarly' | 'batchRequestResolution' | 'batchSettleResolution' | 'batchVoidExpired';

function batches<T>(values: T[], size = 40) {
  const result: T[][] = [];
  for (let i = 0; i < values.length; i += size) result.push(values.slice(i, i + size));
  return result;
}

/** V2 markets are maintained through the V2 factory, V2.1 markets (trading cutoff set) through the V2.1 factory. */
function factories() {
  const list: { generation: 'v2' | 'v2.1'; address: Address; abi: typeof ARCSIGNAL_FACTORY_V2_ABI }[] = [];
  if (ARCSIGNAL_V2_ENABLED && ARCSIGNAL_V2_FACTORY_ADDRESS) {
    list.push({ generation: 'v2', address: ARCSIGNAL_V2_FACTORY_ADDRESS, abi: ARCSIGNAL_FACTORY_V2_ABI });
  }
  if (ARCSIGNAL_V2_1_ENABLED && ARCSIGNAL_V2_1_FACTORY_ADDRESS) {
    list.push({ generation: 'v2.1', address: ARCSIGNAL_V2_1_FACTORY_ADDRESS, abi: ARCSIGNAL_FACTORY_V2_1_ABI as unknown as typeof ARCSIGNAL_FACTORY_V2_ABI });
  }
  return list;
}

async function maintainV2(request: Request) {
  const authorization = authorizeCronRequest(request, { signing: true });
  if (!authorization.ok) return authorization.response;
  // V3 markets are in the same tables but follow their own rule, and only the owner console settles them.
  if (getNetwork(authorization.network).markets.version === 'v3') {
    return NextResponse.json({ skipped: true, reason: 'This network runs V3, which is settled from the owner console' });
  }
  const targets = factories();
  if (targets.length === 0) {
    return NextResponse.json({ maintained: false, skipped: true, reason: 'Probex V2 is not deployed/configured' });
  }
  if (process.env.ENABLE_V2_MAINTENANCE !== 'true') {
    return NextResponse.json({ maintained: false, skipped: true, reason: 'ENABLE_V2_MAINTENANCE is not true' });
  }
  const transport = http(RPC_URL, { retryCount: 2, retryDelay: 250, timeout: 8_000 });
  const publicClient = createPublicClient({ chain: arcChain, transport });
  const signer = await cronSigner(authorization.network, 'resolver', publicClient);
  if (!signer.ok) return signer.response;
  const { account } = signer;

  try {
    const walletClient = createWalletClient({ chain: arcChain, transport, account });
    for (const factory of targets) {
      const role = await publicClient.readContract({ address: factory.address, abi: factory.abi, functionName: 'RESOLUTION_OPERATOR_ROLE' });
      const authorized = await publicClient.readContract({
        address: factory.address, abi: factory.abi, functionName: 'hasRole', args: [role, account.address],
      });
      if (!authorized) {
        return NextResponse.json({ error: `Configured wallet lacks the ${factory.generation} resolution operator role` }, { status: 503 });
      }
    }

    const sql = getSql();
    const rows = await sql`
      select market_id, market_address, market_state, oracle_state, close_time, liveness, void_after, resolution_requested_at,
        (to_jsonb(markets_v2.*) ->> 'trading_cutoff') as trading_cutoff,
        (to_jsonb(markets_v2.*) ->> 'closed_early_at') as closed_early_at
      from markets_v2
      where chain_id = ${BigInt(arcChain.id)} and market_state in ('OPEN', 'CLOSED')
      order by close_time asc limit 240
    ` as MaintenanceMarket[];
    // Mirrored markets close early (V2.1 only) once the venue has a final result, stopped trading or sits at an
    // extreme price for at least an hour (review I3). Ambiguous goes to the operator (review C1).
    const venueSettled = new Set<string>((await sql`
      select lower(arc_market_id) as id from external_market_settlements
      where chain_id = ${BigInt(arcChain.id)}
        and (status = 'SOURCE_RESOLVED' or (status = 'SOURCE_PENDING'
          and (source_outcome_evidence ->> '_tradingHaltSince')::timestamptz <= now() - interval '1 hour'))
    `.catch(() => [])).map((r) => String(r.id)));
    const now = BigInt(Math.floor(Date.now() / 1000));
    const toRow = (row: MaintenanceMarket): MaintenanceRow => ({
      marketId: row.market_id,
      marketAddress: row.market_address as Address,
      marketState: row.market_state,
      oracleState: row.oracle_state,
      closeTime: BigInt(row.close_time),
      liveness: BigInt(row.liveness),
      voidAfter: BigInt(row.void_after),
      resolutionRequestedAt: row.resolution_requested_at === null ? null : BigInt(row.resolution_requested_at),
      isV2_1: row.trading_cutoff !== null,
      closedEarlyAt: row.closed_early_at === null ? null : BigInt(row.closed_early_at),
    });

    const receipts: Array<{ factory: string; action: string; hash: Hash; status: string }> = [];
    const candidates: Record<string, Record<string, number>> = {};
    for (const factory of targets) {
      const plan = planMaintenance(
        rows.map(toRow).filter((row) => row.isV2_1 === (factory.generation === 'v2.1')),
        now,
        venueSettled,
      );
      candidates[factory.generation] = {
        close: plan.close.length, closeEarly: plan.closeEarly.length, request: plan.request.length,
        settle: plan.settle.length, void: plan.void.length,
      };
      const execute = async (functionName: FactoryFunction, markets: Address[]) => {
        for (const marketBatch of batches(markets)) {
          const { request: simulated } = await publicClient.simulateContract({
            account,
            address: factory.address,
            abi: factory.abi,
            functionName: functionName as 'batchSyncState',
            args: [marketBatch],
          });
          const hash = await walletClient.writeContract(simulated);
          const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: 1, timeout: 30_000 });
          receipts.push({ factory: factory.generation, action: functionName, hash, status: receipt.status });
          if (receipt.status !== 'success') throw new Error(`${functionName} transaction reverted: ${hash}`);
        }
      };
      await execute('batchSyncState', plan.close);
      if (factory.generation === 'v2.1') await execute('batchCloseEarly', plan.closeEarly);
      await execute('batchRequestResolution', plan.request);
      await execute('batchSettleResolution', plan.settle);
      await execute('batchVoidExpired', plan.void);
    }
    return NextResponse.json({ maintained: receipts.length > 0, candidates, receipts });
  } catch (error) {
    console.error('V2 maintenance failed:', error);
    return NextResponse.json({ error: 'V2 maintenance failed', message: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

export async function GET(request: Request) { return maintainV2(request); }
export async function POST(request: Request) { return maintainV2(request); }
