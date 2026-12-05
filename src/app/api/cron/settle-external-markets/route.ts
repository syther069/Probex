import { NextResponse } from 'next/server';
import { authorizeCronRequest } from '@/lib/cron-auth';
import {
  listExternalSettlementsForReconciliation,
  markExternalSettlementUnavailable,
  updateExternalSettlementOutcome,
} from '@/lib/markets/externalSettlement';
import type { LiveMarketSource } from '@/lib/markets/liveMarketTypes';
import { inferKalshiOutcome, inferManifoldOutcome, inferPolymarketOutcome, venueTradingHalt, type OutcomeState } from '@/lib/markets/source-outcome';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

function sourceUrls(source: LiveMarketSource, externalMarketId: string) {
  if (source === 'polymarket') {
    return [
      `https://gamma-api.polymarket.com/markets/${encodeURIComponent(externalMarketId)}`,
      `https://gamma-api.polymarket.com/markets?id=${encodeURIComponent(externalMarketId)}`,
      `https://gamma-api.polymarket.com/markets?condition_id=${encodeURIComponent(externalMarketId)}`,
    ];
  }
  if (source === 'kalshi') {
    // Public market data, no key. Same two hosts as the aggregator.
    return [
      `https://api.elections.kalshi.com/trade-api/v2/markets/${encodeURIComponent(externalMarketId)}`,
      `https://external-api.kalshi.com/trade-api/v2/markets/${encodeURIComponent(externalMarketId)}`,
    ];
  }
  if (source === 'manifold') return [`https://api.manifold.markets/v0/market/${encodeURIComponent(externalMarketId)}`];
  return [];
}

async function fetchJson(url: string) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(url, {
      headers: { accept: 'application/json', 'user-agent': 'ArcSignal external-settlement/1.0' },
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    return await response.json() as unknown;
  } finally {
    clearTimeout(timer);
  }
}

function unwrapPayload(payload: unknown): Record<string, unknown> {
  if (Array.isArray(payload)) return (payload[0] && typeof payload[0] === 'object' ? payload[0] : {}) as Record<string, unknown>;
  if (payload && typeof payload === 'object') return payload as Record<string, unknown>;
  return {};
}

function inferOutcome(source: LiveMarketSource, payload: Record<string, unknown>): OutcomeState {
  if (source === 'polymarket') return inferPolymarketOutcome(payload);
  if (source === 'kalshi') return inferKalshiOutcome(payload);
  if (source === 'manifold') return inferManifoldOutcome(payload);
  return { status: 'ambiguous', evidence: payload, message: 'Unsupported external source.' };
}

type SourceRead = OutcomeState | { status: 'unavailable'; message: string };

async function readSourceOutcome(source: LiveMarketSource, externalMarketId: string): Promise<SourceRead> {
  const errors: string[] = [];
  for (const url of sourceUrls(source, externalMarketId)) {
    try {
      const payload = unwrapPayload(await fetchJson(url));
      return inferOutcome(source, payload);
    } catch (error) {
      errors.push(`${url}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { status: 'unavailable', message: `Unable to fetch the committed external source: ${errors.join('; ')}`.slice(0, 1000) };
}

async function settleExternalMarkets(request: Request) {
  const authorization = authorizeCronRequest(request);
  if (!authorization.ok) return authorization.response;
  // Off by default (HANDOFF rule 5). Checked after auth so the flag state is not public.
  if (process.env.ENABLE_EXTERNAL_SETTLEMENT_SYNC !== 'true') {
    return NextResponse.json({ settled: false, skipped: true, reason: 'ENABLE_EXTERNAL_SETTLEMENT_SYNC is not true' });
  }
  const url = new URL(request.url);
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') ?? 60)));
  const candidates = await listExternalSettlementsForReconciliation(limit);
  const results = [];

  for (const candidate of candidates) {
    const outcome = await readSourceOutcome(candidate.source, candidate.externalMarketId);
    if (outcome.status === 'unavailable') {
      // Keep the last venue state: an outage must not void or settle a market (review C1).
      await markExternalSettlementUnavailable(candidate.liveMarketId, outcome.message);
      results.push({ liveMarketId: candidate.liveMarketId, status: 'UNAVAILABLE', message: outcome.message });
    } else if (outcome.status === 'resolved') {
      const record = await updateExternalSettlementOutcome({
        liveMarketId: candidate.liveMarketId,
        status: 'SOURCE_RESOLVED',
        sourceOutcome: outcome.outcome,
        evidence: outcome.evidence,
      });
      results.push({ liveMarketId: candidate.liveMarketId, status: 'SOURCE_RESOLVED', sourceOutcome: outcome.outcome, arcMarketId: record?.arcMarketId });
    } else if (outcome.status === 'ambiguous') {
      const record = await updateExternalSettlementOutcome({
        liveMarketId: candidate.liveMarketId,
        status: 'SOURCE_AMBIGUOUS',
        evidence: outcome.evidence,
        errorMessage: outcome.message,
      });
      results.push({ liveMarketId: candidate.liveMarketId, status: 'SOURCE_AMBIGUOUS', message: outcome.message, arcMarketId: record?.arcMarketId });
    } else {
      // Review I3: mark a venue that stopped trading or sits at an extreme price; maintain-v2 closes the mirror early.
      const payload = (outcome.evidence && typeof outcome.evidence === 'object' ? outcome.evidence : {}) as Record<string, unknown>;
      const tradingHalt = venueTradingHalt(candidate.source, payload);
      const record = await updateExternalSettlementOutcome({
        liveMarketId: candidate.liveMarketId,
        status: 'SOURCE_PENDING',
        evidence: tradingHalt ? { ...payload, _tradingHalt: tradingHalt } : outcome.evidence,
      });
      results.push({ liveMarketId: candidate.liveMarketId, status: 'SOURCE_PENDING', tradingHalt, arcMarketId: record?.arcMarketId });
    }
  }

  return NextResponse.json({ reconciled: results.length, results });
}

export async function GET(request: Request) { return settleExternalMarkets(request); }
export async function POST(request: Request) { return settleExternalMarkets(request); }
