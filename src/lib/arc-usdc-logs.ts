import { parseAbiItem, type PublicClient } from 'viem';

/**
 * USDC flows from Arc's EIP-7708 system emitter (rebuild plan Phase 1 task 8).
 *
 * Arc logs every USDC movement (native sends, and the native leg of ERC-20 transfers, mints and burns) as a standard
 * `Transfer(from, to, value)` from one system address, with `value` at 18 decimals. A normal ERC-20 transfer ALSO
 * emits a 6-decimal Transfer from the USDC contract, so only the emitter stream is counted here, never both.
 * Order by blockNumber + logIndex, never by timestamp (consecutive sub-second blocks can share one). Gas is not
 * emitted. Source: docs.arc.io/arc/references/usdc-system-events.md and evm-differences.md (read 2026-11-24).
 * Off unless ENABLE_ARC_USDC_LOG_INDEXING=true.
 */
export const ARC_USDC_SYSTEM_EMITTER = '0xffffFFFfFFffffffffffffffFfFFFfffFFFfFFfE' as const;
export const TRANSFER_EVENT = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)');
const NATIVE_TO_ERC20 = 10n ** 12n; // 18-decimal native USDC -> 6-decimal USDC

export type ArcUsdcTransferLog = {
  address: string;
  from: string;
  to: string;
  /** 18 decimals when address is the system emitter. */
  value: bigint;
  blockNumber: bigint;
  logIndex: number;
  transactionHash: string;
};

export type MarketUsdcFlow = { inflow: bigint; outflow: bigint; transfers: number };

export function isArcUsdcLogIndexingEnabled(flag: string | undefined): boolean {
  return flag?.trim().toLowerCase() === 'true';
}

/**
 * Per-market USDC moved in and out, in 6-decimal USDC units.
 * `marketByAddress` maps each lowercased market and AMM address to its market id; movements between two addresses
 * of the same market (market <-> its own AMM) are internal and not counted.
 */
export function aggregateMarketUsdcFlows(
  logs: ArcUsdcTransferLog[],
  marketByAddress: Map<string, string>,
): Map<string, MarketUsdcFlow> {
  const emitter = ARC_USDC_SYSTEM_EMITTER.toLowerCase();
  const lookup = new Map([...marketByAddress].map(([address, id]) => [address.toLowerCase(), id]));
  const seen = new Set<string>();
  const flows = new Map<string, MarketUsdcFlow>();
  const entry = (id: string) => flows.get(id) ?? flows.set(id, { inflow: 0n, outflow: 0n, transfers: 0 }).get(id)!;

  const ordered = [...logs].sort((a, b) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1));
  for (const log of ordered) {
    if (log.address.toLowerCase() !== emitter) continue;
    const key = `${log.transactionHash.toLowerCase()}:${log.logIndex}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const fromId = lookup.get(log.from.toLowerCase());
    const toId = lookup.get(log.to.toLowerCase());
    if (fromId === toId) continue; // internal to one market, or touches no market at all
    const amount = log.value / NATIVE_TO_ERC20;
    if (toId) { const e = entry(toId); e.inflow += amount; e.transfers += 1; }
    if (fromId) { const e = entry(fromId); e.outflow += amount; e.transfers += 1; }
  }
  return flows;
}

/** Reads the emitter's Transfer logs for a block range (read-only). */
export async function fetchArcUsdcTransferLogs(
  client: Pick<PublicClient, 'getLogs'>,
  range: { fromBlock: bigint; toBlock: bigint },
): Promise<ArcUsdcTransferLog[]> {
  const logs = await client.getLogs({ address: ARC_USDC_SYSTEM_EMITTER, event: TRANSFER_EVENT, ...range });
  return logs.map((l) => ({
    address: l.address,
    from: l.args.from ?? '',
    to: l.args.to ?? '',
    value: l.args.value ?? 0n,
    blockNumber: l.blockNumber ?? 0n,
    logIndex: l.logIndex ?? 0,
    transactionHash: l.transactionHash ?? '',
  }));
}
