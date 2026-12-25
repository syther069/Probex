/**
 * What settlement reads from Arc for V3 markets. Everything comes from the factory and the markets it created, never from
 * our database, so a late or changed index cannot decide a result.
 */
import type { Address, Hash, Hex, PublicClient } from 'viem';
import { PROBEX_FACTORY_V3_ABI, PROBEX_MARKET_V3_ABI, PROBEX_SETTLEMENT_ORACLE_V3_ABI } from '@/lib/contracts-v3-abis';
import { CHAINLINK_DECIMALS } from '@/lib/price-cross-check';
import type { FeedRound, RoundReader } from '@/lib/price-rule';

export const MARKET_STATE = { open: 0, closed: 1, resolved: 2, voided: 3 } as const;
/** Same numbers for the market's oracleState and the oracle's request state. */
export const REQUEST_STATE = { none: 0, requested: 1, proposed: 2, disputed: 3, settled: 4 } as const;
/** The oracle refuses a proposal that leaves less than this, after liveness, before voidAfter. */
export const ARBITRATION_SECONDS = 172_800;

export type V3Request = { state: number; bond: bigint; liveness: number; requestedAt: number; proposedAt: number; proposedPrice: bigint };
export type V3Market = {
  address: Address; marketId: Hash; marketState: number; oracleState: number; closeTime: number; closedEarlyAt: number; voidAfter: number;
  liveness: number; oracle: Address; requestKey: Hash; resolutionSourceHash: Hash; ancillaryData: Hex; request: V3Request | null;
};
type Client = Pick<PublicClient, 'readContract' | 'multicall' | 'getBlock'>;

const FIELDS = [
  'marketId', 'closeTime', 'closedEarlyAt', 'voidAfter', 'liveness', 'oracleAdapter', 'oracleRequestKey', 'resolutionSourceHash', 'ancillaryData',
] as const;

/** Every market that still needs something, with its request, at one block. Any read that fails throws. */
export async function readUnsettledMarkets(client: Client, factory: Address): Promise<{ now: number; markets: V3Market[] }> {
  const block = await client.getBlock();
  const at = { blockNumber: block.number!, allowFailure: false } as const;
  const all = await client.readContract({ address: factory, abi: PROBEX_FACTORY_V3_ABI, functionName: 'allMarkets', blockNumber: block.number! }) as readonly Address[];
  const read = (address: Address, functionName: string) => ({ address, abi: PROBEX_MARKET_V3_ABI, functionName }) as { address: Address; abi: typeof PROBEX_MARKET_V3_ABI; functionName: 'closeTime' };
  const states = await client.multicall({ ...at, contracts: all.flatMap((m) => [read(m, 'marketState'), read(m, 'oracleState')]) }) as unknown as number[];
  const open = all.map((address, i) => ({ address, marketState: Number(states[2 * i]), oracleState: Number(states[2 * i + 1]) }))
    // A cancelled market with an open dispute still holds the bond in the oracle.
    .filter((m) => m.marketState <= MARKET_STATE.closed || (m.marketState === MARKET_STATE.voided && m.oracleState === REQUEST_STATE.disputed));
  const values = await client.multicall({ ...at, contracts: open.flatMap((m) => FIELDS.map((f) => read(m.address, f))) }) as unknown[];
  const markets = open.map((m, i): V3Market => {
    const [marketId, closeTime, closedEarlyAt, voidAfter, liveness, oracle, requestKey, resolutionSourceHash, ancillaryData] = values.slice(i * FIELDS.length, (i + 1) * FIELDS.length);
    return {
      ...m, marketId: marketId as Hash, closeTime: Number(closeTime), closedEarlyAt: Number(closedEarlyAt), voidAfter: Number(voidAfter), liveness: Number(liveness),
      oracle: oracle as Address, requestKey: requestKey as Hash, resolutionSourceHash: resolutionSourceHash as Hash, ancillaryData: ancillaryData as Hex, request: null,
    };
  });
  const asked = markets.filter((m) => m.oracleState !== REQUEST_STATE.none);
  const requests = await client.multicall({
    ...at, contracts: asked.map((m) => ({ address: m.oracle, abi: PROBEX_SETTLEMENT_ORACLE_V3_ABI, functionName: 'getRequest' as const, args: [m.requestKey] as const })),
  }) as unknown as { state: number; bond: bigint; liveness: bigint; requestedAt: bigint; proposedAt: bigint; proposedPrice: bigint }[];
  asked.forEach((m, i) => {
    const r = requests[i];
    m.request = { state: Number(r.state), bond: r.bond, liveness: Number(r.liveness), requestedAt: Number(r.requestedAt), proposedAt: Number(r.proposedAt), proposedPrice: r.proposedPrice };
  });
  return { now: Number(block.timestamp), markets };
}

const ROUND = [
  { name: 'roundId', type: 'uint80' }, { name: 'answer', type: 'int256' }, { name: 'startedAt', type: 'uint256' },
  { name: 'updatedAt', type: 'uint256' }, { name: 'answeredInRound', type: 'uint80' },
] as const;
const AGGREGATOR_ABI = [
  { type: 'function', name: 'latestRoundData', stateMutability: 'view', inputs: [], outputs: ROUND },
  { type: 'function', name: 'getRoundData', stateMutability: 'view', inputs: [{ name: '_roundId', type: 'uint80' }], outputs: ROUND },
] as const;

/** One Chainlink feed, as the price rule reads it. */
export function chainlinkFeed(client: Pick<PublicClient, 'readContract'>, address: Address): RoundReader {
  const toRound = ([roundId, answer, , updatedAt]: readonly [bigint, bigint, bigint, bigint, bigint]): FeedRound =>
    ({ roundId, price: Number(answer) / 10 ** CHAINLINK_DECIMALS, updatedAt: Number(updatedAt) });
  return {
    latest: async () => toRound(await client.readContract({ address, abi: AGGREGATOR_ABI, functionName: 'latestRoundData' })),
    round: async (roundId) => toRound(await client.readContract({ address, abi: AGGREGATOR_ABI, functionName: 'getRoundData', args: [roundId] })),
  };
}
