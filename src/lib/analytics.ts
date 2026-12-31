/**
 * The numbers of the public Analytics page. Pure: analytics-store.ts reads the rows, this turns them into figures.
 *
 * Rules for every number:
 * - It comes from a stored row, a contract event or a block. Nothing is estimated.
 * - Unknown is null, never zero. The page says "unknown" for null.
 * - A market counts when it has a real question, as on the Markets page. The store reads V2.1 and V3 markets only.
 */
import type { IndexedTotals } from './indexed-markets';
import { MARKET_CATEGORIES, marketTopic, type MarketCategoryKey } from './market-categories';
import { v2YesProbability } from './market-insight';
import { hasRealQuestion } from './public-markets';
import { median, summarizeAgentForecasts } from './signal-intelligence/forecast-summary';
import { parseXIntentDisplay, xIntentLabel } from './x-intent-display';

/** Below this many results a share is shown as "2 of 4" only, never as a percentage. */
export const SMALL_SAMPLE = 10;
const EARLY_SAMPLE = 50;
const CHART_DAYS = 30;
const NEXT_MARKETS = 5;
const DAY_MS = 86_400_000;

export type AnalyticsMarket = {
  marketId: string; marketAddress: string; ammAddress: string; yesTokenAddress: string;
  /** The market's request in the settlement oracle; proposals and disputes carry it. */
  requestKey: string | null;
  state: string; outcome: string | null;
  /** Unix seconds; the cutoff is how long before the close trading stops. */
  closeTime: number; tradingCutoff: number; closedEarlyAt: number | null; disputeSeconds: number;
  question: string | null; category: string | null; analysis: unknown;
};

/** One contract event from the index, in chain order. `contract` is lower case. */
export type AnalyticsEvent = { name: string; contract: string; block: number; tx: string; payload: Record<string, unknown> };

export type AnalyticsInput = {
  /** Where the index stands; null when it was never read, and then trading is unknown. */
  indexed: { block: number; at: string } | null;
  markets: AnalyticsMarket[];
  events: AnalyticsEvent[];
  /** The newest money check of each market, in raw USDC (6 decimals); null when they could not be read. */
  checks: { marketAddress: string; held: string; owed: string; solvent: boolean; block: number }[] | null;
  /** Every stored forecast of the AI agents, revisions included; null when they could not be read. */
  forecasts: { marketId: string; agentId: string; probability: number; confidence: number; modelProvider: string; at: string }[] | null;
  /** The value a settlement read from its source, where one was saved. */
  observed: { marketId: string; provider: string | null; value: string; at: string | null }[];
  /** Block number to UTC day (YYYY-MM-DD) for the blocks with trades; null when Arc could not be read. */
  tradeDays: Record<string, string> | null;
  olderPools: IndexedTotals | null;
};

type Reading = { yes: number; right: boolean };
export type Score = { right: number; total: number };

export type MarketResult = {
  marketId: string; question: string; result: 'YES' | 'NO' | 'CANCELLED';
  sourceName: string | null; sourceUrl: string | null; rule: string | null;
  observed: { provider: string | null; value: string; at: string | null } | null;
  closedAt: number; finalAt: number | null; secondsToFinal: number | null; disputeSeconds: number;
  /** Null when it is not known. */
  disputed: boolean | null;
  proposedTx: string | null; finalTx: string | null;
  /** Mainnet: the first proposal and when; null when nobody proposed a result, undefined when that is not known. */
  proposal?: { result: 'YES' | 'NO' | 'CANCELLED'; at: number } | null;
  /** What each side said before trading stopped; null where there was no real reading, or the market was cancelled. */
  x: Reading | null; market: (Reading & { trades: number }) | null; ai: (Reading & { agents: number }) | null;
};

export type LiveMarket = { marketId: string; question: string; topic: string; label: string | null; closeTime: number };
export type TradeDay = { day: string; usdc: number; trades: number };

export type Analytics = {
  indexed: AnalyticsInput['indexed'];
  markets: { total: number; open: number; waiting: number; resolved: number; cancelled: number; fromX: number; picks: number; /** Mainnet: trading ended without a match, so there is nothing to settle. */ unused?: number };
  trading: {
    usdc: number; trades: number; wallets: number; marketsTraded: number;
    byMarket: { marketId: string; question: string; usdc: number; trades: number; wallets: number }[];
    /** Every day from the first trade (30 at most) to the day of the index; null when the days are unknown. */
    byDay: TradeDay[] | null;
  } | null;
  startingLiquidity: { usdc: number; markets: number } | null;
  money: { heldUsdc: number; owedUsdc: number; checked: number; total: number; short: number } | null;
  results: MarketResult[];
  medianSecondsToFinal: number | null;
  /** `results`: markets that ended YES or NO. `allThree`: those where X, the market and the AI all had a reading. */
  record: { x: Score; market: Score | null; ai: Score | null; results: number; allThree: number };
  live: { topics: { key: MarketCategoryKey; label: string; count: number }[]; next: LiveMarket[]; waiting: LiveMarket[] };
  olderPools: IndexedTotals | null;
};

const lower = (v: unknown) => (typeof v === 'string' ? v.toLowerCase() : '');
const usdc = (raw: bigint) => Number(raw) / 1e6;

function micro(v: unknown): bigint {
  try { return typeof v === 'string' || typeof v === 'number' ? BigInt(v) : 0n; } catch { return 0n; }
}

/** Unix seconds from an event value, or null. */
function seconds(v: unknown): number | null {
  const n = typeof v === 'string' || typeof v === 'number' ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

const closedAt = (m: AnalyticsMarket) => m.closedEarlyAt || m.closeTime;
const tradingStops = (m: AnalyticsMarket) => Math.min(m.closeTime - m.tradingCutoff, m.closedEarlyAt || Infinity);

type Status = 'open' | 'waiting' | 'resolved' | 'cancelled';

/** The stored state moves only when the index is updated, so an OPEN market whose trading has stopped is waiting. */
function statusOf(m: AnalyticsMarket, now: number): Status {
  if (m.state === 'VOIDED') return 'cancelled';
  if (m.state === 'RESOLVED') return m.outcome === 'YES' || m.outcome === 'NO' ? 'resolved' : 'cancelled';
  return m.state === 'OPEN' && now < tradingStops(m) ? 'open' : 'waiting';
}

/**
 * The chance of YES the pool showed after its last trade, from the pool's own events: the starting tokens plus and minus
 * every swap. The contract allows no trade after trading stops, so this is the last price before the close. Null without a
 * trade: the 50% of an untouched pool is where Probex started it, not what anyone thinks.
 */
function poolReading(events: AnalyticsEvent[], yesToken: string): { yes: number; trades: number } | null {
  let yes = 0n;
  let no = 0n;
  let trades = 0;
  let price: number | null = null;
  for (const { name, payload: p } of events) {
    if (name === 'LiquidityAdded') { yes += micro(p.yesAmount); no += micro(p.noAmount); }
    if (name === 'LiquidityRemoved') { yes -= micro(p.yesAmount); no -= micro(p.noAmount); }
    if (name !== 'Swap') continue;
    const [paid, got] = [micro(p.amountIn) - micro(p.protocolFee), micro(p.amountOut)];
    if (lower(p.tokenIn) === lower(yesToken)) { yes += paid; no -= got; } else { no += paid; yes -= got; }
    trades += 1;
    price = v2YesProbability(yes, no);
  }
  return price === null ? null : { yes: price, trades };
}

/** Each agent's last forecast before trading stopped, then the same median the market page shows (two agents at least). */
export function aiReading(rows: NonNullable<AnalyticsInput['forecasts']>, stop: number): { yes: number; agents: number } | null {
  const last = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const at = Date.parse(row.at);
    if (!(at < stop * 1000)) continue;
    const seen = last.get(row.agentId);
    if (!seen || at > Date.parse(seen.at)) last.set(row.agentId, row);
  }
  const summary = summarizeAgentForecasts([...last.values()]);
  return summary && { yes: summary.probability / 100, agents: summary.agreement.total };
}

/** 50% or more counts as YES, the rule the AI leaderboard states. */
export const isRight = (yes: number, result: 'YES' | 'NO') => (yes >= 0.5) === (result === 'YES');

function groupBy<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
  return groups;
}

/** Every day from the first one with trades (30 at most) to `until`, a UTC day, with the empty days between them. */
export function everyDay(rows: TradeDay[], until: string): TradeDay[] {
  if (!rows.length) return [];
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const known = [...byDay.keys()].sort();
  const end = Date.parse([until, known[known.length - 1]].sort()[1]);
  const start = Math.max(Date.parse(known[0]), end - (CHART_DAYS - 1) * DAY_MS);
  return Array.from({ length: (end - start) / DAY_MS + 1 }, (_, i) => {
    const day = new Date(start + i * DAY_MS).toISOString().slice(0, 10);
    return byDay.get(day) ?? { day, usdc: 0, trades: 0 };
  });
}

function tradesByDay(trades: { block: number; usdc: bigint }[], days: Record<string, string> | null, indexedAt: string): TradeDay[] | null {
  if (!days || trades.some((t) => !days[t.block])) return null;
  const rows = [...groupBy(trades, (t) => days[t.block])].map(([day, own]) => ({ day, usdc: usdc(own.reduce((sum, t) => sum + t.usdc, 0n)), trades: own.length }));
  return everyDay(rows, indexedAt.slice(0, 10));
}

function tradingOf(input: AnalyticsInput, markets: AnalyticsMarket[]): Analytics['trading'] {
  if (!input.indexed) return null;
  const byAddress = new Map(markets.map((m) => [lower(m.marketAddress), m]));
  // One trade makes one router event and one pool swap. Only the router's is counted, so no trade counts twice.
  const trades = input.events.flatMap(({ name, block, payload: p }) => {
    const market = name === 'Bought' || name === 'Sold' ? byAddress.get(lower(p.market)) : undefined;
    if (!market) return [];
    // The wallet that paid or sold, not where the tokens or the USDC went.
    return [{ market, block, usdc: micro(name === 'Bought' ? p.usdcIn : p.usdcOut), wallet: lower(name === 'Bought' ? p.payer : p.seller) }];
  });
  const sums = (rows: typeof trades) => ({ usdc: usdc(rows.reduce((sum, t) => sum + t.usdc, 0n)), trades: rows.length, wallets: new Set(rows.map((t) => t.wallet)).size });
  const byMarket = [...groupBy(trades, (t) => t.market.marketId).values()]
    .map((rows) => ({ marketId: rows[0].market.marketId, question: rows[0].market.question ?? '', ...sums(rows) }))
    .sort((a, b) => b.usdc - a.usdc);
  return { ...sums(trades), marketsTraded: byMarket.length, byMarket, byDay: tradesByDay(trades, input.tradeDays, input.indexed.at) };
}

function resultOf(m: AnalyticsMarket, input: AnalyticsInput, own: AnalyticsEvent[], request: AnalyticsEvent[], pool: AnalyticsEvent[]): MarketResult {
  const intent = parseXIntentDisplay(m.analysis);
  const result = m.state === 'RESOLVED' && (m.outcome === 'YES' || m.outcome === 'NO') ? m.outcome : 'CANCELLED';
  const last = (rows: AnalyticsEvent[], ...names: string[]) => rows.filter((e) => names.includes(e.name)).at(-1);
  const final = last(own, 'MarketResolved', 'MarketVoided');
  const finalAt = seconds(final?.payload.resolvedAt ?? final?.payload.voidedAt);
  const observed = input.observed.find((o) => lower(o.marketId) === lower(m.marketId));

  const judge = <T extends { yes: number }>(reading: T | null) => (reading && result !== 'CANCELLED' ? { ...reading, right: isRight(reading.yes, result) } : null);
  const forecasts = (input.forecasts ?? []).filter((f) => lower(f.marketId) === lower(m.marketId));
  return {
    marketId: m.marketId, question: m.question ?? '', result,
    sourceName: intent?.sourceName ?? null, sourceUrl: intent?.sourceUrl ?? null, rule: intent?.rule ?? null,
    observed: observed ? { provider: observed.provider, value: observed.value, at: observed.at } : null,
    closedAt: closedAt(m), finalAt, secondsToFinal: finalAt === null ? null : finalAt - closedAt(m),
    disputeSeconds: m.disputeSeconds, disputed: Boolean(last(request, 'OutcomeDisputed') ?? last(own, 'ResolutionDisputed')),
    proposedTx: last(request, 'OutcomeProposed')?.tx ?? null, finalTx: final?.tx ?? null,
    // The reading of X was saved when the market was published, so it is always older than the close.
    x: judge(intent && intent.xLean !== null ? { yes: intent.xLean } : null),
    market: judge(poolReading(pool, m.yesTokenAddress)),
    ai: judge(aiReading(forecasts, tradingStops(m))),
  };
}

export function scoreOf(readings: (Reading | null)[]): Score {
  const known = readings.filter((r) => r !== null);
  return { right: known.filter((r) => r.right).length, total: known.length };
}

export function buildAnalytics(input: AnalyticsInput, now: number): Analytics {
  const markets = input.markets.filter(hasRealQuestion);
  const status = new Map(markets.map((m) => [m, statusOf(m, now)]));
  const only = (wanted: Status) => markets.filter((m) => status.get(m) === wanted);
  const labelOf = (m: AnalyticsMarket) => { const intent = parseXIntentDisplay(m.analysis); return intent && xIntentLabel(intent); };
  const origins = markets.map((m) => parseXIntentDisplay(m.analysis)?.origin);

  const byContract = groupBy(input.events, (e) => e.contract);
  const byRequest = groupBy(input.events.filter((e) => e.payload.requestKey), (e) => lower(e.payload.requestKey));
  const results = markets.filter((m) => status.get(m) === 'resolved' || status.get(m) === 'cancelled')
    .map((m) => resultOf(m, input, byContract.get(lower(m.marketAddress)) ?? [], byRequest.get(lower(m.requestKey)) ?? [], byContract.get(lower(m.ammAddress)) ?? []))
    .sort((a, b) => (b.finalAt ?? b.closedAt) - (a.finalAt ?? a.closedAt));
  const ended = results.filter((r) => r.result !== 'CANCELLED');
  const waits = results.flatMap((r) => (r.secondsToFinal === null ? [] : [r.secondsToFinal]));

  const addresses = new Set(markets.map((m) => lower(m.marketAddress)));
  const checks = (input.checks ?? []).filter((c) => addresses.has(lower(c.marketAddress)));
  const seeds = input.events.filter((e) => (e.name === 'MarketCreatedV2_1' || e.name === 'MarketCreatedV3') && addresses.has(lower(e.payload.market)));

  const topicOf = (m: AnalyticsMarket) => MARKET_CATEGORIES.find((c) => c.key === marketTopic(m.category))!;
  const topics = [...groupBy(only('open'), (m) => topicOf(m).key).values()]
    .map((rows) => ({ ...topicOf(rows[0]), count: rows.length }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const list = (rows: AnalyticsMarket[]): LiveMarket[] => [...rows].sort((a, b) => a.closeTime - b.closeTime)
    .map((m) => ({ marketId: m.marketId, question: m.question ?? '', topic: topicOf(m).label, label: labelOf(m), closeTime: m.closeTime }));

  return {
    indexed: input.indexed,
    markets: {
      total: markets.length, open: only('open').length, waiting: only('waiting').length, resolved: only('resolved').length, cancelled: only('cancelled').length,
      fromX: origins.filter((o) => o === 'x').length, picks: origins.filter((o) => o === 'calendar').length,
    },
    trading: tradingOf(input, markets),
    startingLiquidity: input.indexed && { usdc: usdc(seeds.reduce((sum, e) => sum + micro(e.payload.initialLiquidity), 0n)), markets: seeds.length },
    money: checks.length ? {
      heldUsdc: usdc(checks.reduce((sum, c) => sum + micro(c.held), 0n)), owedUsdc: usdc(checks.reduce((sum, c) => sum + micro(c.owed), 0n)),
      checked: checks.length, total: markets.length, short: checks.filter((c) => !c.solvent).length,
    } : null,
    results,
    medianSecondsToFinal: waits.length ? median(waits) : null,
    record: {
      x: scoreOf(ended.map((r) => r.x)), market: scoreOf(ended.map((r) => r.market)), ai: input.forecasts && scoreOf(ended.map((r) => r.ai)),
      results: ended.length, allThree: ended.filter((r) => r.x && r.market && r.ai).length,
    },
    live: { topics, next: list(only('open')).slice(0, NEXT_MARKETS), waiting: list(only('waiting')) },
    olderPools: input.olderPools,
  };
}

/** What a record over `results` finished markets is worth. `alone`: only one side has a record, so nobody is compared. */
export function recordNote(results: number, alone = false): string {
  if (results === 0) return 'No market has a final result yet, so there is no record to judge.';
  const count = `${results} result${results === 1 ? '' : 's'} so far`;
  if (results < SMALL_SAMPLE) return `Only ${count}. That is far too few to say ${alone ? 'how good it is' : 'who forecasts best'}.`;
  return results < EARLY_SAMPLE ? `${count}: an early sign, not proof.` : `${count}.`;
}

/** "1 day 8 hours": the two largest units, rounded down. */
export function formatSpan(total: number): string {
  const units = ([['day', 86_400], ['hour', 3600], ['minute', 60]] as const);
  const first = units.findIndex(([, size]) => total >= size);
  if (first < 0) return 'under a minute';
  let rest = total;
  return units.slice(first, first + 2).flatMap(([name, size]) => {
    const n = Math.floor(rest / size);
    rest -= n * size;
    return n ? [`${n} ${name}${n === 1 ? '' : 's'}`] : [];
  }).join(' ');
}
