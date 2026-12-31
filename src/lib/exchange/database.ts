import type { AnalyticsInput } from '@/lib/analytics';
import { marketScope, type DataScope } from '@/lib/market-scope';
import { getNetwork } from '@/lib/networks';
import { networkEnv } from '@/lib/networks-server';
import { eventForecastsEnabled } from '@/lib/signal-intelligence/flags';
import type { ForecastSummary } from '@/lib/signal-intelligence/forecast-summary';
import { getEventForecastSummaries, getForecastHistory } from '@/lib/signal-intelligence/event-forecast-store';

export const NO_DATABASE = 'Mainnet has no database of its own: DATABASE_URL_MAINNET is missing, or it is the one of testnet.';

/**
 * The database of mainnet: what our site adds to the markets of the exchange. Null while there is none. The address of the testnet
 * database is no database for mainnet, so the rows of the two networks can never be in one place.
 */
export function forecastDatabase(): DataScope | null {
  const own = networkEnv('DATABASE_URL', 'mainnet');
  if (!own || getNetwork('mainnet').source !== 'exchange' || own === networkEnv('DATABASE_URL', 'testnet')) return null;
  const { chainId, sql } = marketScope('mainnet');
  return { chainId, sql };
}

/** The AI forecast that each of these markets shows. Null when they could not be read, or while forecasts are switched off. */
export async function mainnetSummaries(marketIds: string[]): Promise<Map<string, ForecastSummary> | null> {
  const scope = forecastDatabase();
  if (!eventForecastsEnabled()) return null;
  if (!scope) return new Map();
  return getEventForecastSummaries(marketIds, scope).catch((error) => {
    console.warn('Forecasts of mainnet could not be read:', error instanceof Error ? error.message : String(error));
    return null;
  });
}

/** The stored forecasts for the record of right and wrong. Null when they could not be read; without a database none was ever made. */
export async function mainnetForecasts(marketIds: string[]): Promise<AnalyticsInput['forecasts']> {
  const scope = forecastDatabase();
  if (!eventForecastsEnabled()) return null;
  if (!scope) return [];
  return getForecastHistory(marketIds, scope).catch((error) => {
    console.warn('Forecasts of mainnet could not be read:', error instanceof Error ? error.message : String(error));
    return null;
  });
}
