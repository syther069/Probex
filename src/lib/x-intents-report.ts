/**
 * X Intents performance report (V2 Stage E, spec phase 16). Pure: the route reads stored rows and this turns them into
 * figures. It reports only; nothing here feeds scoring or publishing. A figure that nothing records is listed under
 * notMeasured, never shown as zero.
 * The pipeline section (independent audit, phase 11) shows where the scan and enrich passes stand, and the cost funnel
 * (phase 9) divides the same spend over scans, topics found, valid drafts, researched, approved, published and traded.
 * Trades are pool Swap events (the indexer reads every market's pool; each router buy or sell makes one swap, and adding
 * liquidity makes none). USDC volume and traders need the router's Bought/Sold events (index-v2_1 stores them); while the
 * index holds none on the network they stay null. Volume is never collateral or liquidity.
 */

import { abandoned, type ResearchState, type ResearchStatus } from '@/lib/x-intents-research';

export type ReportIntent = {
  id: string;
  status: string;
  category: string;
  question: string;
  createdAt: string;
  decidedAt: string | null;
  /** evidence.editedAt is set: approved with edited wording (recorded from 2026-12-14). */
  edited: boolean;
  publishedMarketId: string | null;
  error: string | null;
  /** The scan run that stored it (evidence version 2), and its Stage C research state; absent on older rows. */
  scanRunId?: string | null;
  research?: ResearchState | null;
};

export type ReportRun = {
  /** Absent on inputs built before the pipeline section. */
  id?: string;
  startedAt: string;
  finishedAt?: string | null;
  drafted: number; grokCalls: number; rejected: unknown[]; errors: string[];
};

/** A scan's drafts are overdue for research an hour after the scan finished. */
export const RESEARCH_OVERDUE_MS = 60 * 60_000;
export type ReportMarket = {
  marketId: string; marketAddress: string; ammAddress: string; yesTokenAddress: string;
  marketState: string; oracleState: string; outcome: string | null;
};
export type TradeEvent = { eventName: string; contractAddress: string; payload: unknown };
export type ReportSpend = {
  usd: number; attempts: number; unknownAttempts: number; billedAttempts: number; failedAttempts: number;
  /** The first X Intents call in the ledger on this network (any time); null when there is none. */
  firstAt: string | null;
};

export type ReportInput = {
  chainId: number;
  testnet: boolean;
  windowDays: number;
  generatedAt: string;
  intents: ReportIntent[];
  runs: ReportRun[];
  markets: ReportMarket[];
  /** Pool Swap events of the published markets' pools. */
  swaps: TradeEvent[];
  /** Router Bought and Sold events for the published markets; null when the index has none on this network at all. */
  routerTrades: TradeEvent[] | null;
  indexUpdatedAt: string | null;
  /** X Intents attempts in the usage ledger; null when the ledger table is missing. */
  spend: ReportSpend | null;
};

export type MarketTrading = {
  intentId: string;
  question: string;
  marketId: string;
  marketState: string | null;
  /** Pool swaps; null when the market is not in the market index. */
  trades: number | null;
  /** Swaps ran both ways (YES in and NO in). */
  bothDirections: boolean | null;
  volumeUsdc: number | null;
  traders: number | null;
};

const APPROVED = new Set(['approved', 'published', 'failed']);
const STATES = ['OPEN', 'CLOSED', 'RESOLVED', 'VOIDED'] as const;

const ROUTER_NOT_MEASURED = { metric: 'USDC volume and unique traders', why: 'The index holds no router buys or sells on this network yet. The V2.1 indexer reads them, but only runs where V2.1 is enabled.' };

const NOT_MEASURED = [
  { metric: 'Market detail views', why: 'No page-view tracking exists.' },
  { metric: 'Returning users', why: 'No page-view tracking exists.' },
  { metric: 'Return visits after resolution', why: 'No page-view tracking exists.' },
  { metric: 'Coming Soon interest', why: 'The watchlist is not built (needs a migration).' },
  { metric: 'First trade latency', why: 'The event index stores no block time.' },
  { metric: 'Trading relative to liquidity', why: 'Pool liquidity per market is not read here.' },
  { metric: 'Operator review time', why: 'Only the decision time is stored, not when review started.' },
  { metric: 'Disputes and ambiguous resolutions', why: 'Not linked to X Intents yet; see the market page.' },
  { metric: 'Topics discovered', why: 'Runs store drafts and dropped candidates, not the topics scanned.' },
  { metric: 'Time from discovery to publication', why: 'No publication time is stored; the decision time is shown.' },
  { metric: 'Share of verified active topics', why: 'Activity checks are stored per draft, not summed per run.' },
  { metric: 'Rewrite rate', why: 'Reviewer rewrites are shown per draft in the creation queue, not counted here.' },
  { metric: 'Trades within 24 hours', why: 'The event index stores no block time.' },
  { metric: 'Settlement completion time', why: 'No settlement time is stored.' },
  { metric: 'Incorrect source or timing incidents', why: 'Not recorded anywhere.' },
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

function tradingFor(intent: ReportIntent, market: ReportMarket | undefined, swaps: TradeEvent[], router: TradeEvent[] | null): MarketTrading {
  const base = { intentId: intent.id, question: intent.question, marketId: intent.publishedMarketId ?? '' };
  if (!market) return { ...base, marketState: null, trades: null, bothDirections: null, volumeUsdc: null, traders: null };
  const amm = market.ammAddress.toLowerCase();
  const yesToken = market.yesTokenAddress.toLowerCase();
  let trades = 0;
  const directions = new Set<boolean>();
  for (const s of swaps) {
    const p = s.payload as Record<string, unknown> | null;
    if (s.eventName !== 'Swap' || s.contractAddress.toLowerCase() !== amm || !p || typeof p !== 'object') continue;
    trades += 1;
    directions.add(lower(p.tokenIn) === yesToken);
  }
  let volumeUsdc: number | null = null;
  let traders: number | null = null;
  if (router) {
    const address = market.marketAddress.toLowerCase();
    let volume = 0n;
    const who = new Set<string>();
    for (const t of router) {
      const p = t.payload as Record<string, unknown> | null;
      if (!p || typeof p !== 'object' || lower(p.market) !== address) continue;
      // A trader is whoever paid USDC in (buy) or sold tokens (sell), not where the tokens or USDC went.
      if (t.eventName === 'Bought') { volume += micro(p.usdcIn); who.add(lower(p.payer)); }
      else if (t.eventName === 'Sold') { volume += micro(p.usdcOut); who.add(lower(p.seller)); }
    }
    volumeUsdc = Number(volume) / 1e6;
    traders = who.size;
  }
  return { ...base, marketState: market.marketState, trades, bothDirections: directions.size === 2, volumeUsdc, traders };
}

/** Research states in which a draft still waits for a pass. */
const WAITING: ResearchStatus[] = ['pending', 'deferred_budget', 'deferred_time', 'retryable_failure', 'partially_completed'];

/**
 * Independent audit, phase 11: where the scan and enrich passes stand. Waiting drafts only (status draft), by research
 * state; overdue: a waiting draft of a scan that finished over an hour ago and is not researched; reason missing: a
 * waiting or failed state with no step saying why; abandoned: every allowed lease expired without the research saved.
 */
function pipelineOf(input: ReportInput) {
  const now = new Date(input.generatedAt);
  const last = [...input.runs].sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
  const finishedOf = new Map(input.runs.filter((r) => r.id).map((r) => [r.id as string, r.finishedAt ?? null]));
  const waiting = input.intents.filter((i) => i.status === 'draft');
  const research: Record<string, number> = {};
  const overdue: string[] = [];
  const reasonMissing: string[] = [];
  const abandonedIds: string[] = [];
  let lastEnrich: { at: string; passId: string | null } | null = null;
  for (const i of input.intents) {
    const r = i.research;
    if (r && r.runId && (!lastEnrich || r.updatedAt > lastEnrich.at)) lastEnrich = { at: r.updatedAt, passId: r.runId };
  }
  for (const i of waiting) {
    const r = i.research ?? null;
    const state = r ? r.state : 'none';
    research[state] = (research[state] ?? 0) + 1;
    if (r && abandoned(r, now)) abandonedIds.push(i.id);
    // Drafts stored before evidence carried the run id: the run whose start and finish contain the creation time,
    // as the enrich pass's own lookup (scanRunDrafts) does.
    const runId = i.scanRunId ?? r?.scanRunId ?? input.runs.find((x) => x.finishedAt && i.createdAt >= x.startedAt && i.createdAt <= x.finishedAt)?.id;
    const finished = runId ? finishedOf.get(runId) : null;
    if (finished && now.getTime() - Date.parse(finished) > RESEARCH_OVERDUE_MS && (!r || WAITING.includes(r.state))) overdue.push(i.id);
    const needsReason = r && (r.state === 'deferred_budget' || r.state === 'deferred_time' || r.state === 'retryable_failure' || r.state === 'permanent_failure');
    if (needsReason && !r.deferredSteps.length && !r.failedSteps.length) reasonMissing.push(i.id);
  }
  return {
    lastScan: last ? { id: last.id ?? null, startedAt: last.startedAt, finishedAt: last.finishedAt ?? null, drafted: last.drafted, grokCalls: last.grokCalls } : null,
    lastEnrich,
    drafts: waiting.length,
    research,
    overdue,
    reasonMissing,
    abandoned: abandonedIds,
  };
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
  const tradingRows = published.map((i) => tradingFor(i, marketOf(i), input.swaps, input.routerTrades));
  const known = tradingRows.filter((m) => m.trades !== null);
  const trading = {
    router: input.routerTrades === null ? 'not_indexed' as const : 'indexed' as const,
    indexUpdatedAt: input.indexUpdatedAt,
    markets: tradingRows,
    summary: {
      markets: known.length,
      withTrades: known.filter((m) => (m.trades ?? 0) > 0).length,
      bothDirections: known.filter((m) => m.bothDirections).length,
      zeroTrades: known.filter((m) => m.trades === 0).length,
      medianTrades: median(known.map((m) => m.trades ?? 0)),
      medianVolumeUsdc: input.routerTrades === null ? null : median(known.map((m) => m.volumeUsdc ?? 0)),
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
  // Divide only by drafts the ledger could have paid for: those created since its first X Intents call.
  const paid = (list: ReportIntent[]) => (spend?.firstAt ? list.filter((i) => i.createdAt >= (spend.firstAt as string)).length : 0);
  const per = (list: ReportIntent[]) => { const n = paid(list); return spend && spend.attempts > 0 && n > 0 ? spend.usd / n : null; };
  // Phase 9: the same spend over every stage. Runs and topics count only since the ledger's first X Intents call too.
  // A run counts once it ends after the first recorded call (the run that made that call started just before it).
  const paidRuns = spend?.firstAt ? runs.filter((r) => (r.finishedAt ?? r.startedAt) >= (spend.firstAt as string)) : [];
  const topics = paidRuns.reduce((n, r) => n + (r.drafted || 0) + r.rejected.length, 0);
  const researched = intents.filter((i) => i.research?.state === 'completed');
  const tradedIds = new Set(tradingRows.filter((m) => (m.trades ?? 0) > 0).map((m) => m.intentId));
  const traded = published.filter((i) => tradedIds.has(i.id));
  const over = (n: number) => (spend && spend.attempts > 0 && n > 0 ? spend.usd / n : null);
  const funnel = {
    scans: paidRuns.length, topics, valid: paid(intents), researched: paid(researched), approved: paid(approved),
    published: paid(published), traded: paid(traded),
    perScanUsd: over(paidRuns.length), perTopicUsd: over(topics), perValidUsd: per(intents), perResearchedUsd: per(researched),
    perApprovedUsd: per(approved), perPublishedUsd: per(published), perTradedUsd: per(traded),
  };
  const cost = {
    status: spend === null ? 'ledger_missing' as const : spend.attempts === 0 ? 'no_usage' as const : 'recorded' as const,
    totalUsd: spend ? spend.usd : null,
    attempts: spend?.attempts ?? null,
    billedAttempts: spend?.billedAttempts ?? null,
    unknownAttempts: spend?.unknownAttempts ?? null,
    failureRate: spend && spend.attempts > 0 ? spend.failedAttempts / spend.attempts : null,
    since: spend?.firstAt ?? null,
    perDraftUsd: per(intents),
    perApprovedUsd: per(approved),
    perPublishedUsd: per(published),
    funnel,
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
    pipeline: pipelineOf(input),
    notMeasured: [...(input.routerTrades === null ? [ROUTER_NOT_MEASURED] : []), ...NOT_MEASURED].map((m) => ({ ...m })),
  };
}

export type IntentReport = ReturnType<typeof buildIntentReport>;
