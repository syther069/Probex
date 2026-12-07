/** Event forecasts (AI forecast, pick and agreement for V2 and V2.1 markets). Off unless ENABLE_EVENT_FORECASTS=true. */
export function eventForecastsEnabled(): boolean {
  return process.env.ENABLE_EVENT_FORECASTS === 'true';
}
