/**
 * The owner's country setting for new buys: TRADE_BLOCKED_COUNTRIES_<NETWORK>, two-letter codes separated by commas. Empty
 * means off, which is the default. While it is on, a visitor whose country is not known cannot buy either. A value that
 * is not a list of codes throws, so a typing mistake stops buys instead of quietly blocking nobody.
 */
export function tradeBlocked(country: string | null, setting: string | undefined): boolean {
  const codes = (setting ?? '').split(',').map((code) => code.trim().toUpperCase()).filter(Boolean);
  if (codes.length === 0) return false;
  if (!codes.every((code) => /^[A-Z]{2}$/.test(code))) throw new Error('TRADE_BLOCKED_COUNTRIES must be two-letter country codes separated by commas');
  const from = country?.trim().toUpperCase() ?? '';
  return !/^[A-Z]{2}$/.test(from) || from === 'XX' || codes.includes(from);
}
