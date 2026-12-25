import { networkPath } from './network-selection';
import type { NetworkId } from './networks';
import type { BuyCheck } from './trade-limits';

/** Asks our server about this wallet's limits. Throws when there is no clear answer. The first check of a day reads more of the chain. */
export async function fetchBuyCheck(network: NetworkId, wallet: string): Promise<BuyCheck> {
  const response = await fetch(networkPath(`/api/trade-check?address=${wallet}`, network), { cache: 'no-store', signal: AbortSignal.timeout(45_000) });
  const body = await response.json().catch(() => null) as { blocked?: unknown; spentRaw?: unknown } | null;
  if (!response.ok || typeof body?.blocked !== 'boolean' || typeof body.spentRaw !== 'string' || !/^\d+$/.test(body.spentRaw)) {
    throw new Error('The trade limits could not be checked');
  }
  return { blocked: body.blocked, spent: BigInt(body.spentRaw) };
}
