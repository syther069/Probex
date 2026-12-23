import type { SerializableMarket } from './types';
import type { MarketScope } from './market-scope';
import { getV2_1Markets } from './v2-repository';
import { toSerializableV2Markets } from './v2-market-adapter';
import { publicMarkets } from './public-markets';

const PUBLIC_MARKET_LIMIT = 300;

/**
 * Every public market of one network: current contracts only (V2.1 or V3), real question, open first. Throws when the
 * index cannot be read, so callers can show "unavailable" instead of a falsely empty list. Returns [] when the network
 * has no contracts configured, and for a V3 network in prelaunch, where nothing is public yet.
 */
export async function getPublicMarkets(scope: MarketScope, limit = PUBLIC_MARKET_LIMIT): Promise<SerializableMarket[]> {
  if (!scope.enabled || !scope.live) return [];
  const records = await getV2_1Markets(scope, limit);
  return publicMarkets(await toSerializableV2Markets(records, scope));
}
