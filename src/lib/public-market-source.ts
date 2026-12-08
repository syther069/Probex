import type { SerializableMarket } from './types';
import { getV2_1Markets, v2Availability } from './v2-repository';
import { toSerializableV2Markets } from './v2-market-adapter';
import { publicMarkets } from './public-markets';

const PUBLIC_MARKET_LIMIT = 300;

/**
 * Every public market: V2.1 only, real question, open first. Throws when the V2.1 index cannot be read, so callers
 * can show "unavailable" instead of a falsely empty list. Returns [] when V2.1 is switched off.
 */
export async function getPublicMarkets(limit = PUBLIC_MARKET_LIMIT): Promise<SerializableMarket[]> {
  if (!v2Availability().enabled) return [];
  const records = await getV2_1Markets(limit);
  return publicMarkets(await toSerializableV2Markets(records));
}
