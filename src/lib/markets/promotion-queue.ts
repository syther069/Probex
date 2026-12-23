import { getSql } from '@/lib/db';
import { arcChain } from '@/lib/contracts';
import { externalMarketScore } from '@/lib/market-sort';
import type { ArcSignalLiveMarket, LiveMarketSource } from './liveMarketTypes';
import { PROMOTION_CATEGORIES } from './promotion';
import { promotionCloseTime, promotionQuality, type QualityReport } from './promotion-quality';

/**
 * Operator promotion queue (rebuild plan Phase 3), following the trend-drafts pattern. The promotion-queue cron adds
 * candidates; the operator approves or rejects each in the owner console; promote-live-markets publishes approved rows
 * only. Every transition is a guarded update, so a decision can't be applied twice.
 */
export type CandidateStatus = 'queued' | 'approved' | 'publishing' | 'rejected' | 'published' | 'failed' | 'expired';
export type OtherVenue = NonNullable<ArcSignalLiveMarket['otherVenues']>[number];

export type PromotionCandidate = {
  id: string;
  liveMarketId: string;
  source: LiveMarketSource;
  externalMarketId: string | null;
  category: string;
  question: string;
  sourceUrl: string;
  closeTime: string | null;
  resolutionSource: string | null;
  venuePrice: number | null;
  volume: number | null;
  liquidity: number | null;
  quality: QualityReport;
  otherVenues: OtherVenue[];
  oddsGapPoints: number | null;
  matchConfirmed: boolean;
  status: CandidateStatus;
  decidedAt: string | null;
  publishedMarketId: string | null;
  lastError: string | null;
  createdAt: string | null;
  /** The row version the operator saw; approval can be pinned to it. */
  updatedAt: string | null;
};

export function queueLimit(): number {
  const n = Number(process.env.PROMOTION_QUEUE_LIMIT ?? 40);
  return Number.isInteger(n) ? Math.max(1, Math.min(200, n)) : 40;
}

export function candidateFromMarket(market: ArcSignalLiveMarket, now = Date.now()): PromotionCandidate {
  const close = promotionCloseTime(market);
  return {
    id: `${arcChain.id}:${market.id}`,
    liveMarketId: market.id,
    source: market.source,
    externalMarketId: market.externalMarketId ?? null,
    category: market.category,
    question: market.question,
    sourceUrl: market.sourceUrl,
    closeTime: close === null ? null : new Date(close).toISOString(),
    resolutionSource: market.resolutionSource ?? null,
    venuePrice: Number.isFinite(market.marketProbability) ? market.marketProbability : null,
    volume: market.volume ?? null,
    liquidity: market.liquidity ?? null,
    quality: promotionQuality(market, now),
    otherVenues: market.otherVenues ?? [],
    oddsGapPoints: market.oddsGapPoints ?? null,
    matchConfirmed: false,
    status: 'queued',
    decidedAt: null,
    publishedMarketId: null,
    lastError: null,
    createdAt: null,
    updatedAt: null,
  };
}

/**
 * Which live markets enter the queue: external venues in an allowed category, not on Arc yet, with no failing quality
 * check (a blocked candidate could never be approved, so it would only be noise). Biggest odds gap first, then
 * activity, up to `limit`.
 */
export function selectForQueue(markets: ArcSignalLiveMarket[], now = Date.now(), limit = queueLimit()): PromotionCandidate[] {
  return markets
    .filter((market) => market.source !== 'internal' && PROMOTION_CATEGORIES.includes(market.category) && !market.arcSettlement?.marketId)
    .map((market) => ({ market, candidate: candidateFromMarket(market, now) }))
    .filter(({ candidate }) => !candidate.quality.blocked)
    .sort((a, b) => ((b.market.oddsGapPoints ?? -1) - (a.market.oddsGapPoints ?? -1))
      || (externalMarketScore(b.market) - externalMarketScore(a.market)))
    .slice(0, limit)
    .map(({ candidate }) => candidate);
}

/** Insert new candidates; refresh price, gap and quality only on rows still waiting for review. */
export async function queueCandidates(markets: ArcSignalLiveMarket[], now = Date.now(), limit = queueLimit()): Promise<number> {
  const sql = getSql();
  const candidates = selectForQueue(markets, now, limit);
  for (const c of candidates) {
    await sql`insert into promotion_candidates (
        id, chain_id, live_market_id, source, external_market_id, category, question, source_url, close_time,
        resolution_source, venue_price, volume, liquidity, quality, other_venues, odds_gap_points, status
      ) values (
        ${c.id}, ${arcChain.id}, ${c.liveMarketId}, ${c.source}, ${c.externalMarketId}, ${c.category}, ${c.question},
        ${c.sourceUrl}, ${c.closeTime}, ${c.resolutionSource}, ${c.venuePrice}, ${c.volume}, ${c.liquidity},
        ${JSON.stringify(c.quality)}::jsonb, ${JSON.stringify(c.otherVenues)}::jsonb, ${c.oddsGapPoints}, 'queued'
      )
      on conflict (chain_id, live_market_id) do update set
        venue_price = excluded.venue_price, volume = excluded.volume, liquidity = excluded.liquidity,
        close_time = excluded.close_time, resolution_source = excluded.resolution_source, quality = excluded.quality,
        other_venues = excluded.other_venues, odds_gap_points = excluded.odds_gap_points, updated_at = now()
      where promotion_candidates.status = 'queued'`;
  }
  return candidates.length;
}

function iso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

const num = (value: unknown) => (value === null || value === undefined ? null : Number(value));

export function toCandidate(r: Record<string, unknown>): PromotionCandidate {
  return {
    id: String(r.id),
    liveMarketId: String(r.live_market_id),
    source: String(r.source) as LiveMarketSource,
    externalMarketId: r.external_market_id ? String(r.external_market_id) : null,
    category: String(r.category),
    question: String(r.question),
    sourceUrl: String(r.source_url),
    closeTime: iso(r.close_time),
    resolutionSource: r.resolution_source ? String(r.resolution_source) : null,
    venuePrice: num(r.venue_price),
    volume: num(r.volume),
    liquidity: num(r.liquidity),
    quality: (r.quality ?? { checks: [], blocked: true }) as QualityReport,
    otherVenues: (Array.isArray(r.other_venues) ? r.other_venues : []) as OtherVenue[],
    oddsGapPoints: num(r.odds_gap_points),
    matchConfirmed: r.match_confirmed === true,
    status: String(r.status) as CandidateStatus,
    decidedAt: iso(r.decided_at),
    publishedMarketId: r.published_market_id ? String(r.published_market_id) : null,
    lastError: r.last_error ? String(r.last_error) : null,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

/** Waiting candidates first (biggest odds gap, then volume); then decided ones, newest first. */
export async function listCandidates(limit = 100): Promise<PromotionCandidate[]> {
  const rows = await getSql()`select * from promotion_candidates where chain_id = ${arcChain.id}
    order by (status = 'queued') desc, odds_gap_points desc nulls last, volume desc nulls last, updated_at desc
    limit ${limit}`;
  return rows.map(toCandidate);
}

export async function getCandidate(id: string): Promise<PromotionCandidate | null> {
  const rows = await getSql()`select * from promotion_candidates where id = ${id} and chain_id = ${arcChain.id} limit 1`;
  return rows[0] ? toCandidate(rows[0]) : null;
}

/**
 * Approve or reject one waiting candidate. Approval also requires an unblocked quality report and a close time more
 * than 24h away; `confirmMatch` records that the operator checked the other venues ask the same question.
 */
export async function decideCandidate(
  id: string,
  decision: 'approved' | 'rejected',
  opts: { confirmMatch?: boolean; seenUpdatedAt?: string | null } = {},
): Promise<boolean> {
  const sql = getSql();
  const rows = decision === 'approved'
    ? await sql`update promotion_candidates set status = 'approved', decided_at = now(), updated_at = now(),
          match_confirmed = ${opts.confirmMatch === true}
        where id = ${id} and chain_id = ${arcChain.id} and status = 'queued'
          and coalesce((quality->>'blocked')::boolean, true) = false
          and close_time > now() + interval '24 hours'
          -- To the second: the value read back through toCandidate has no fraction, so an exact match never holds.
          and (${opts.seenUpdatedAt ?? null}::timestamptz is null
            or date_trunc('second', updated_at) = date_trunc('second', ${opts.seenUpdatedAt ?? null}::timestamptz))
        returning id`
    : await sql`update promotion_candidates set status = 'rejected', decided_at = now(), updated_at = now()
        where id = ${id} and chain_id = ${arcChain.id} and status = 'queued' returning id`;
  return rows.length > 0;
}

export async function retryFailed(id: string): Promise<boolean> {
  const rows = await getSql()`update promotion_candidates set status = 'approved', decided_at = now(), updated_at = now(), last_error = null
    where id = ${id} and chain_id = ${arcChain.id} and status = 'failed' returning id`;
  return rows.length > 0;
}

/**
 * Housekeeping, run with every queue refresh: expire rows within 24h of close; send approvals older than 6h back to
 * review (they can no longer be published); release rows stuck in `publishing` for 15 minutes (a crashed run) so the
 * next run can retry them. The factory's marketById check makes a retry safe if the market was in fact created.
 */
export async function expireStale(): Promise<number> {
  const sql = getSql();
  const rows = await sql`update promotion_candidates set status = 'expired', updated_at = now(),
      last_error = 'Closes within 24 hours'
    where chain_id = ${arcChain.id} and status in ('queued', 'approved') and close_time <= now() + interval '24 hours'
    returning id`;
  await sql`update promotion_candidates set status = 'queued', decided_at = null, updated_at = now(),
      last_error = 'Approval older than 6 hours; review again'
    where chain_id = ${arcChain.id} and status = 'approved' and decided_at <= now() - interval '6 hours'`;
  await sql`update promotion_candidates set status = 'approved', updated_at = now()
    where chain_id = ${arcChain.id} and status = 'publishing' and updated_at < now() - interval '15 minutes'`;
  return rows.length;
}

/** Approved candidates not yet published, oldest decision first. Approvals older than 6h must be re-approved. */
export async function approvedToPublish(limit = 3): Promise<PromotionCandidate[]> {
  const rows = await getSql()`select * from promotion_candidates
    where chain_id = ${arcChain.id} and status = 'approved' and decided_at > now() - interval '6 hours'
    order by decided_at asc limit ${limit}`;
  return rows.map(toCandidate);
}

/**
 * Claims one approved candidate for this run (approved → publishing). Only one run can win; the loser gets null and
 * must not touch the market. Approvals older than 6h are not claimed.
 */
export async function claimForPublish(id: string): Promise<PromotionCandidate | null> {
  const rows = await getSql()`update promotion_candidates set status = 'publishing', updated_at = now()
    where id = ${id} and chain_id = ${arcChain.id} and status = 'approved' and decided_at > now() - interval '6 hours'
    returning *`;
  return rows[0] ? toCandidate(rows[0]) : null;
}

export async function markPublished(id: string, marketId: string) {
  await getSql()`update promotion_candidates set status = 'published', published_market_id = ${marketId}, last_error = null,
    updated_at = now() where id = ${id} and chain_id = ${arcChain.id} and status in ('approved', 'publishing')`;
}

export async function markFailed(id: string, error: string) {
  await getSql()`update promotion_candidates set status = 'failed', last_error = ${error.slice(0, 300)}, updated_at = now()
    where id = ${id} and chain_id = ${arcChain.id} and status in ('approved', 'publishing')`;
}

export type PublicationPlan = {
  ready: { candidate: PromotionCandidate; market: ArcSignalLiveMarket; closeTimeSec: number }[];
  failed: { candidate: PromotionCandidate; reason: string }[];
  /** The venue could not be reached this run: leave the candidate for the next run. */
  skipped: { candidate: PromotionCandidate; reason: string }[];
};

/**
 * Right before publishing, each approved candidate is checked again against the venue's current listing: still
 * listed, quality still unblocked, and the exact close time taken from the venue (never a fallback).
 */
export function planPublication(
  candidates: PromotionCandidate[],
  live: ArcSignalLiveMarket[],
  now = Date.now(),
  unavailable: Set<string> = new Set(),
): PublicationPlan {
  const byId = new Map(live.map((market) => [market.id, market]));
  const plan: PublicationPlan = { ready: [], failed: [], skipped: [] };
  for (const candidate of candidates) {
    if (candidate.status !== 'approved' && candidate.status !== 'publishing') {
      plan.failed.push({ candidate, reason: `Not approved (status ${candidate.status})` });
      continue;
    }
    if (unavailable.has(candidate.liveMarketId)) {
      plan.skipped.push({ candidate, reason: 'Venue unreachable; will retry' });
      continue;
    }
    const market = byId.get(candidate.liveMarketId);
    if (!market) {
      plan.failed.push({ candidate, reason: 'No longer listed by the venue' });
      continue;
    }
    const quality = promotionQuality(market, now);
    if (quality.blocked) {
      const failing = quality.checks.filter((c) => c.level === 'fail').map((c) => `${c.id}: ${c.reason}`).join('; ');
      plan.failed.push({ candidate, reason: `Quality check failed before publishing (${failing})` });
      continue;
    }
    const close = promotionCloseTime(market)!;
    plan.ready.push({ candidate, market, closeTimeSec: Math.floor(close / 1000) });
  }
  return plan;
}

/** Gives a claimed candidate back (publishing → approved) when its venue could not be reached this run. */
export async function releaseClaim(id: string) {
  await getSql()`update promotion_candidates set status = 'approved', updated_at = now()
    where id = ${id} and chain_id = ${arcChain.id} and status = 'publishing'`;
}
