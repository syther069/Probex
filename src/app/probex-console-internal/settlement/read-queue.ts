import { readLiveStates } from '@/lib/admin/chain-actions';
import { listSettlementQueue, siteBehind, withLiveStates } from '@/lib/admin/settlement-queue';
import type { NetworkId } from '@/lib/networks';
import { readOrNull } from '../ActionList';

/** The indexed markets with their states on chain, and the time they were read. Null when the index cannot be read; `live` is null when the chain cannot. */
export async function readQueue(network: NetworkId) {
  const indexed = await readOrNull('settlement queue', () => listSettlementQueue(network));
  if (!indexed) return null;
  const live = indexed.length ? await readOrNull('live market states', () => readLiveStates(network, indexed.map((m) => m.marketAddress))) : new Map();
  return { live, rows: withLiveStates(indexed, live), behind: siteBehind(indexed, live), now: Math.floor(Date.now() / 1000) };
}
