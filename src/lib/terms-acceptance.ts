/**
 * The terms and the risk notice are accepted once per wallet before its first buy with real money. This is kept only in the
 * visitor's browser: we store no record of it. The date is the one in TERMS.md, so changed terms are asked again.
 */
export const TERMS_DATE = '2026-12-24';

const key = (wallet: string) => `probex:terms:${wallet.toLowerCase()}`;
/** For browsers that keep nothing: asked once per visit. */
const thisVisit = new Set<string>();

export function termsAccepted(wallet: string): boolean {
  if (thisVisit.has(key(wallet))) return true;
  try { return localStorage.getItem(key(wallet)) === TERMS_DATE; } catch { return false; }
}

export function acceptTerms(wallet: string): void {
  thisVisit.add(key(wallet));
  try { localStorage.setItem(key(wallet), TERMS_DATE); } catch { /* kept for this visit only */ }
}
