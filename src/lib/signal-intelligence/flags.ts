/** Event forecasts (AI forecast, pick and agreement for V2 and V2.1 markets). Off unless ENABLE_EVENT_FORECASTS=true. */
export function eventForecastsEnabled(): boolean {
  return process.env.ENABLE_EVENT_FORECASTS === 'true';
}

/**
 * Scheduled refresh of event forecasts (revisions). Off unless ENABLE_EVENT_FORECASTS=true and
 * EVENT_FORECAST_REFRESH_HOURS is a positive number: the newest signal on a market must be at least that old.
 * EVENT_FORECAST_MAX_REFRESHES (default 3) caps the revisions per market.
 */
export function refreshSettings(): { hours: number; maxRefreshes: number } | null {
  if (!eventForecastsEnabled()) return null;
  const hours = Number(process.env.EVENT_FORECAST_REFRESH_HOURS);
  if (!Number.isFinite(hours) || hours <= 0) return null;
  const max = Number(process.env.EVENT_FORECAST_MAX_REFRESHES);
  return { hours, maxRefreshes: Number.isInteger(max) && max >= 1 ? max : 3 };
}
