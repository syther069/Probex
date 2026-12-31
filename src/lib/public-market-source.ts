import type { SerializableMarket } from './types';
import type { MarketScope } from './market-scope';
import { getV2_1Markets } from './v2-repository';
import { toSerializableV2Markets } from './v2-market-adapter';
import { mainnetSummaries } from './exchange/database';
import { exchangeMarkets } from './exchange/server';
import { toListedMarket } from './exchange/listed';
import { publicMarkets, sortPublicMarkets } from './public-markets';

const PUBLIC_MARKET_LIMIT = 300;

/**
 * Every public market of one network: current contracts only (V2.1 or V3) or the exchange, real question, open first. Throws when the
 * index cannot be read, so callers can show "unavailable" instead of a falsely empty list. Returns [] when the network
 * has no contracts configured, and for a V3 network in prelaunch, where nothing is public yet.
 */
export async function getPublicMarkets(scope: MarketScope, limit = PUBLIC_MARKET_LIMIT): Promise<SerializableMarket[]> {
  if (!scope.enabled || !scope.live) return [];
  if (scope.version === 'exchange') {
    const markets = await exchangeMarkets();
    // Without its forecast a market is still a market. The list then says that there is none to show.
    const forecasts = await mainnetSummaries(markets.map((m) => m.id));
    return sortPublicMarkets(markets.map((m) => toListedMarket(m, forecasts?.get(m.id)))).slice(0, limit);
  }
  const records = await getV2_1Markets(scope, limit);
  return publicMarkets(await toSerializableV2Markets(records, scope));
}
