/**
 * X Intents performance report (V2 Stage E, spec phase 16). Pure: the route reads stored rows and this turns them into
 * figures. It reports only; nothing here feeds scoring or publishing. A figure that nothing records is listed under
 * notMeasured, never shown as zero. Volume is router Bought usdcIn plus Sold usdcOut: never collateral or liquidity.
 */

export type ReportIntent = {
  id: string;
  status: string;
  category: string;
  kind: string;
  grp: string;
  question: string;
  createdAt: string;
  decidedAt: string | null;
  /** evidence.editedAt is set: approved with edited wording (recorded from 2026-12-14). */
  edited: boolean;
  qualityDecision: string | null;
  publishedMarketId: string | null;
  error: string | null;
};

export type ReportRun = { startedAt: string; drafted: number; grokCalls: number; rejected: unknown[]; errors: string[] };
export type ReportMarket = { marketId: string; marketAddress: string; marketState: string; oracleState: string; outcome: string | null };
export type TradeEvent = { eventName: string; payload: unknown };
export type ReportSpend = { usd: number; attempts: number; unknownAttempts: number; billedAttempts: number };

export type ReportInput = {
  chainId: number;
  testnet: boolean;
  windowDays: number;
  generatedAt: string;
  intents: ReportIntent[];
  runs: ReportRun[];
  markets: ReportMarket[];
  /** Router Bought and Sold events for the published markets; null when the index has none for this network at all. */
  trades: TradeEvent[] | null;
  indexUpdatedAt: string | null;
  /** X Intents attempts in the usage ledger; null when the ledger table is missing. */
  spend: ReportSpend | null;
};

export type MarketTrading = {
  intentId: string;
  question: string;
  marketId: string;
  marketState: string | null;
  trades: number | null;
  volumeUsdc: number | null;
  traders: number | null;
  bothSides: boolean | null;
};

const APPROVED = new Set(['approved', 'published', 'failed']);
const STATES = ['OPEN', 'CLOSED', 'RESOLVED', 'VOIDED'] as const;

const NOT_MEASURED = [
  { metric: 'Market detail views', why: 'No page-view tracking exists.' },
  { metric: 'Returning users', why: 'No page-view tracking exists.' },
  { metric: 'Return visits after resolution', why: 'No page-view tracking exists.' },
  { metric: 'Coming Soon interest', why: 'The watchlist is not built (needs a migration).' },
  { metric: 'First trade latency', why: 'The event index stores no block time.' },
  { metric: 'Trading relative to liquidity', why: 'Pool liquidity per market is not read here.' },
  { metric: 'Operator review time', why: 'Only the decision time is stored, not when review started.' },
  { metric: 'Disputes and ambiguous resolutions', why: 'Not linked to X Intents yet; see the market page.' },
] as const;

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const lower = (v: unknown) => (typeof v === 'string' ? v.toLowerCase() : '');

function micro(v: unknown): bigint {
  try { return typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint' ? BigInt(v) : 0n; } catch { return 0n; }
}

function rejectionReasons(runs: ReportRun[]): { codeRejected: number; reasons: { reason: string; count: number }[] } {
  const counts = new Map<string, number>();
  let codeRejected = 0;
  for (const run of runs) {
    for (const entry of run.rejected) {
      codeRejected += 1;
      const reasons = entry && typeof entry === 'object' && Array.isArray((entry as { reasons?: unknown }).reasons)
        ? ((entry as { reasons: unknown[] }).reasons).filter((r): r is string => typeof r === 'string' && r.trim() !== '')
        : [];
      for (const reason of reasons.length ? reasons : ['no reason recorded']) counts.set(reason, (counts.get(reason) ?? 0) + 1);
    }
  }
  // Most frequent first; "no reason recorded" always last.
  const last = (r: string) => (r === 'no reason recorded' ? 1 : 0);
  const reasons = [...counts].map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => last(a.reason) - last(b.reason) || b.count - a.count);
  return { codeRejected, reasons };
}

function tradingFor(intent: ReportIntent, market: ReportMarket | undefined, trades: TradeEvent[]): MarketTrading {
  const base = { intentId: intent.id, question: intent.question, marketId: intent.publishedMarketId ?? '' };
  if (!market) return { ...base, marketState: null, trades: null, volumeUsdc: null, traders: null, bothSides: null };
  const address = market.marketAddress.toLowerCase();
  let count = 0;
  let volume = 0n;
  const traders = new Set<string>();
  const sides = new Set<boolean>();
  for (const t of trades) {
    const p = t.payload as Record<string, unknown> | null;
    if (!p || typeof p !== 'object' || lower(p.market) !== address) continue;
    if (t.eventName === 'Bought') { volume += micro(p.usdcIn); traders.add(lower(p.payer)); }
    else if (t.eventName === 'Sold') { volume += micro(p.usdcOut); traders.add(lower(p.seller)); }
    else continue;
    count += 1;
    if (typeof p.yes === 'boolean') sides.add(p.yes);
  }
  return { ...base, marketState: market.marketState, trades: count, volumeUsdc: Number(volume) / 1e6, traders: traders.size, bothSides: sides.size === 2 };
}

export function buildIntentReport(input: ReportInput) {
  const { intents, runs } = input;
  const decided = intents.filter((i) => i.decidedAt && (APPROVED.has(i.status) || i.status === 'rejected'));
  const approved = decided.filter((i) => APPROVED.has(i.status));
  const published = intents.filter((i) => i.status === 'published' && i.publishedMarketId);
  const hours = decided.map((i) => (Date.parse(i.decidedAt as string) - Date.parse(i.createdAt)) / 3_600_000).filter(Number.isFinite);
  const { codeRejected, reasons } = rejectionReasons(runs);

  const discovery = {
    runs: runs.length,
    grokCalls: runs.reduce((s, r) => s + (r.grokCalls || 0), 0),
    runErrors: runs.reduce((s, r) => s + r.errors.length, 0),
    codeRejected,
    rejectionReasons: reasons,
    drafts: intents.length,
    decided: decided.length,
    approved: approved.length,
    rejected: decided.length - approved.length,
    pending: intents.filter((i) => i.status === 'draft').length,
    expired: intents.filter((i) => i.status === 'expired').length,
    edited: approved.filter((i) => i.edited).length,
    approvalRate: decided.length ? approved.length / decided.length : null,
    medianHoursToDecision: median(hours),
  };

  const categories = new Map<string, { category: string; drafts: number; approved: number; rejected: number; published: number }>();
  for (const i of intents) {
    const row = categories.get(i.category) ?? { category: i.category, drafts: 0, approved: 0, rejected: 0, published: 0 };
    row.drafts += 1;
    if (i.decidedAt && APPROVED.has(i.status)) row.approved += 1;
    if (i.status === 'rejected') row.rejected += 1;
    if (i.status === 'published') row.published += 1;
    categories.set(i.category, row);
  }
  const byCategory = [...categories.values()].sort((a, b) => b.drafts - a.drafts || a.category.localeCompare(b.category));

  const marketById = new Map(input.markets.map((m) => [m.marketId.toLowerCase(), m]));
  const marketOf = (i: ReportIntent) => marketById.get((i.publishedMarketId ?? '').toLowerCase());
  const tradingRows = input.trades === null ? [] : published.map((i) => tradingFor(i, marketOf(i), input.trades as TradeEvent[]));
  const known = tradingRows.filter((m) => m.trades !== null);
  const trading = {
    status: input.trades === null ? 'not_indexed' as const : 'indexed' as const,
    indexUpdatedAt: input.indexUpdatedAt,
    markets: tradingRows,
    summary: {
      markets: known.length,
      withTrades: known.filter((m) => (m.trades ?? 0) > 0).length,
      bothSides: known.filter((m) => m.bothSides).length,
      zeroTrades: known.filter((m) => m.trades === 0).length,
      medianVolumeUsdc: median(known.map((m) => m.volumeUsdc ?? 0)),
    },
  };

  const byState: Record<(typeof STATES)[number] | 'unknown', number> = { OPEN: 0, CLOSED: 0, RESOLVED: 0, VOIDED: 0, unknown: 0 };
  const outcomes = { YES: 0, NO: 0, UNDETERMINED: 0 };
  for (const i of published) {
    const m = marketOf(i);
    const state = (STATES as readonly string[]).includes(m?.marketState ?? '') ? m!.marketState as (typeof STATES)[number] : 'unknown';
    byState[state] += 1;
    if (m?.outcome === 'YES' || m?.outcome === 'NO' || m?.outcome === 'UNDETERMINED') outcomes[m.outcome] += 1;
  }
  const settlement = {
    byState,
    outcomes,
    publishFailures: intents.filter((i) => i.status === 'failed').map((i) => ({ intentId: i.id, question: i.question, error: i.error })),
  };

  const spend = input.spend;
  const per = (n: number) => (spend && spend.attempts > 0 && n > 0 ? spend.usd / n : null);
  const cost = {
    status: spend === null ? 'ledger_missing' as const : spend.attempts === 0 ? 'no_usage' as const : 'recorded' as const,
    totalUsd: spend ? spend.usd : null,
    attempts: spend?.attempts ?? null,
    billedAttempts: spend?.billedAttempts ?? null,
    unknownAttempts: spend?.unknownAttempts ?? null,
    perDraftUsd: per(intents.length),
    perApprovedUsd: per(approved.length),
    perPublishedUsd: per(published.length),
  };

  return {
    chainId: input.chainId,
    testnet: input.testnet,
    windowDays: input.windowDays,
    generatedAt: input.generatedAt,
    discovery,
    byCategory,
    trading,
    settlement,
    cost,
    notMeasured: NOT_MEASURED.map((m) => ({ ...m })),
  };
}

export type IntentReport = ReturnType<typeof buildIntentReport>;
