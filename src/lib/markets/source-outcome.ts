/**
 * Reads a venue's final YES/NO result from its public API response (settle-external-markets). Pure, so the parsers
 * are tested against recorded responses in src/__tests__/fixtures/providers.
 */

const KALSHI_TERMINAL_STATUSES = ['determined', 'finalized', 'settled', 'resolved'];

export type OutcomeState =
  | { status: 'pending'; evidence: unknown }
  | { status: 'resolved'; outcome: 'YES' | 'NO' | 'UNDETERMINED'; evidence: unknown }
  | { status: 'ambiguous'; evidence: unknown; message: string };

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (value.toLowerCase() === 'true') return true;
    if (value.toLowerCase() === 'false') return false;
  }
  return undefined;
}

function parseJsonArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function terminalLabel(raw: unknown): 'YES' | 'NO' | 'UNDETERMINED' | null {
  const value = asString(raw)?.trim().toUpperCase();
  if (!value) return null;
  if (['YES', 'TRUE', '1', 'Y'].includes(value)) return 'YES';
  if (['NO', 'FALSE', '0', 'N'].includes(value)) return 'NO';
  if (['CANCEL', 'CANCELLED', 'CANCELED', 'N/A', 'NA', 'MKT', 'VOID', 'UNDETERMINED'].includes(value)) return 'UNDETERMINED';
  return null;
}

function inferGenericOutcome(payload: Record<string, unknown>) {
  const directKeys = ['resolution', 'outcome', 'result', 'resolvedOutcome', 'winningOutcome', 'winner', 'answer', 'settlement_value'];
  for (const key of directKeys) {
    const label = terminalLabel(payload[key]);
    if (label) return label;
  }
  const settlementValue = asNumber(payload.settlement_value ?? payload.settlementValue);
  if (settlementValue !== undefined) {
    if (settlementValue >= 99 || settlementValue === 1) return 'YES';
    if (settlementValue <= 1 || settlementValue === 0) return 'NO';
  }
  return null;
}

export function inferPolymarketOutcome(payload: Record<string, unknown>): OutcomeState {
  const closed = asBoolean(payload.closed) ?? asBoolean(payload.resolved) ?? false;
  const generic = inferGenericOutcome(payload);
  if (generic) return { status: 'resolved', outcome: generic, evidence: payload };
  // "closed" only means trading stopped. The result is final once UMA resolved it (review C1): before that a
  // proposed or disputed result can still change, so the market stays pending even at an extreme price.
  const umaResolved = asString(payload.umaResolutionStatus)?.toLowerCase() === 'resolved';
  if (!closed || !umaResolved) return { status: 'pending', evidence: payload };
  const outcomes = parseJsonArray(payload.outcomes).map((outcome) => String(outcome).toUpperCase());
  const prices = parseJsonArray(payload.outcomePrices).map(asNumber);
  if (outcomes.length >= 2 && prices.length >= 2) {
    const max = Math.max(...prices.filter((price): price is number => price !== undefined));
    const index = prices.findIndex((price) => price === max);
    const label = terminalLabel(outcomes[index]);
    if (label && max >= 0.99) return { status: 'resolved', outcome: label, evidence: payload };
  }
  return { status: 'ambiguous', evidence: payload, message: 'Polymarket market is resolved but no binary final outcome was exposed by Gamma.' };
}

export function inferKalshiOutcome(payload: Record<string, unknown>): OutcomeState {
  const market = (payload.market && typeof payload.market === 'object' ? payload.market : payload) as Record<string, unknown>;
  const status = asString(market.status)?.toLowerCase();
  const generic = inferGenericOutcome(market);
  // Kalshi sets `result` ("yes" / "no" / "void") once the market is determined; "closed" only means trading stopped.
  const terminal = status !== undefined && KALSHI_TERMINAL_STATUSES.includes(status);
  if (generic && terminal) {
    return { status: 'resolved', outcome: generic, evidence: payload };
  }
  if (terminal) {
    return { status: 'ambiguous', evidence: payload, message: 'Kalshi market is terminal but no YES/NO settlement value was exposed.' };
  }
  return { status: 'pending', evidence: payload };
}

export function inferManifoldOutcome(payload: Record<string, unknown>): OutcomeState {
  const resolved = asBoolean(payload.isResolved) ?? asBoolean(payload.resolved) ?? false;
  const generic = inferGenericOutcome(payload);
  if (resolved && generic) return { status: 'resolved', outcome: generic, evidence: payload };
  if (resolved) return { status: 'ambiguous', evidence: payload, message: 'Manifold market is resolved but no binary YES/NO result was exposed.' };
  return { status: 'pending', evidence: payload };
}


/**
 * At or beyond this distance from 0 or 1 the venue answer is effectively known (review I3). Kept outside the
 * promotion band (3% to 97%), so a newly promoted mirror does not halt at once.
 */
const EXTREME_PRICE = 0.02;
const KALSHI_TRADING_STATUSES = ['active', 'open', 'initialized', 'unopened'];

function extremeReason(price: number | undefined): string | null {
  if (price === undefined) return null;
  return price >= 1 - EXTREME_PRICE - 1e-9 || price <= EXTREME_PRICE + 1e-9 ? `the venue YES price is ${price}` : null;
}

/**
 * Why a mirrored market must stop trading before its venue settles, or null (review I3): the venue stopped trading,
 * or its YES price is at or beyond 98/2. Otherwise informed traders could drain the mirror's AMM at stale prices.
 * maintain-v2 closes such a V2.1 market early; settlement still waits for the venue's final result.
 */
export function venueTradingHalt(source: string, payload: Record<string, unknown>, nowMs = Date.now()): string | null {
  if (source === 'polymarket') {
    if (asBoolean(payload.closed) === true || asBoolean(payload.acceptingOrders) === false || asBoolean(payload.active) === false) {
      return 'the venue stopped trading';
    }
    const outcomes = parseJsonArray(payload.outcomes).map((o) => String(o).toUpperCase());
    const prices = parseJsonArray(payload.outcomePrices).map(asNumber);
    const yes = outcomes.indexOf('YES');
    return extremeReason(yes >= 0 ? prices[yes] : undefined);
  }
  if (source === 'kalshi') {
    const market = (payload.market && typeof payload.market === 'object' ? payload.market : payload) as Record<string, unknown>;
    const status = asString(market.status)?.toLowerCase();
    if (status && !KALSHI_TRADING_STATUSES.includes(status)) return 'the venue stopped trading';
    const bid = asNumber(market.yes_bid_dollars);
    const ask = asNumber(market.yes_ask_dollars);
    const price = bid !== undefined && ask !== undefined && ask > 0 ? (bid + ask) / 2 : asNumber(market.last_price_dollars);
    return extremeReason(price);
  }
  if (source === 'manifold') {
    const closeTime = asNumber(payload.closeTime);
    if (asBoolean(payload.isResolved) === true || (closeTime !== undefined && closeTime <= nowMs)) return 'the venue stopped trading';
    return extremeReason(asNumber(payload.probability));
  }
  return null;
}
