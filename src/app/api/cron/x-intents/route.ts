import { NextResponse } from 'next/server';
import { activeArcNetwork } from '@/lib/arc-network';
import { arcChain } from '@/lib/contracts';
import { authorizeCronRequest } from '@/lib/cron-auth';
import { xaiConfigured } from '@/lib/xai';
import { xIntentsBudget } from '@/lib/x-intents-budget';
import { jobConfig, runXIntents } from '@/lib/x-intents-job';
import { scanGroup, writeCounterCase } from '@/lib/x-intents-scan';
import { sampleBaseline } from '@/lib/x-intents-baseline';
import { extractDebate } from '@/lib/x-intents-debate';
import { recheckIntent } from '@/lib/x-intents-recheck';
import { reviewDraft } from '@/lib/x-intents-review';
import { checkSource } from '@/lib/x-intents-source-check';
import { shadowConfig } from '@/lib/x-intents-shadow';
import {
  draftsMissingCounterCase, expireOldDrafts, finishRun, grokCallsToday, takeGrokSlot, giveBackGrokSlot, insertIntentDrafts, intentsForEquivalence,
  lastRunStartedAt, liveIntentQuestions, livePriceIntents, liveIntentsForRescore, setCounterCase, startRun, recordObservation, recordActivityState,
  xIntentsSchemaReady, latestRun, scanRunDrafts, claimResearch, saveResearch, openDayRow, recentRuns,
} from '@/lib/x-intents-store';
import { checkVenues } from '@/lib/x-intents-venue';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
// Three Grok scans run in parallel (about 2 minutes each, aborted at 200 s), then counter-cases in parallel: none starts
// after 230 s and every Grok request is aborted at 255 s, so drafts are stored and the run log closed before 300 s.
export const maxDuration = 300;

/** A run id as the store writes it (a UUID); anything else is ignored. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Scheduled: X Intents scan (plan T5). Grok drafts YES/NO markets from X; they wait for an operator in the owner console.
 * This route only drafts and signs nothing (read-only cron secret). Publishing is a separate route.
 * `?pass=enrich` (with X_INTENTS_ENRICH_PASS=true): no scan; the counter-cases and Stage C work for one scan run's
 * drafts (`&run=<scan run id>`, else the newest), with a time budget of its own. Research is leased per draft, so a
 * repeated or overlapping call never pays for a step twice and a pass that died is resumed.
 * X_INTENTS_ENRICH_AUTO=true (off by default): the scheduled call, when its scan is not due, runs the enrich pass for
 * the newest scan run instead, so the existing 5-minute schedule researches each scan's drafts with no new job.
 */
async function run(request: Request) {
  const authorization = authorizeCronRequest(request);
  if (!authorization.ok) return authorization.response;
  if (process.env.ENABLE_X_INTENTS !== 'true') return NextResponse.json({ skipped: true, reason: 'ENABLE_X_INTENTS is not true' });
  if (!xaiConfigured(true)) return NextResponse.json({ error: 'XAI_API_KEY is not configured' }, { status: 503 });
  const params = new URL(request.url).searchParams;
  const pass = params.get('pass') === 'enrich' ? 'enrich' : 'scan';
  const runParam = params.get('run');
  const scanRunId = runParam && UUID.test(runParam) ? runParam : null;
  try {
    const result = await runPass(pass, scanRunId);
    if (result.skipped?.startsWith('Budget')) console.warn(`X Intents run skipped: ${result.skipped}`);
    // The scan was not due: research the newest scan's drafts instead, when that is switched on.
    if (pass === 'scan' && result.skipped?.startsWith('A run started within') && process.env.X_INTENTS_ENRICH_AUTO === 'true') {
      const enrich = await runPass('enrich', null);
      return NextResponse.json({ ...result, enrich });
    }
    return NextResponse.json(result);
  } catch (error) {
    console.error('X Intents run failed:', error);
    return NextResponse.json({ error: 'X Intents run failed', message: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

function runPass(pass: 'scan' | 'enrich', scanRunId: string | null) {
  return runXIntents({
    chainId: arcChain.id,
    pass,
    scanRunId,
    network: activeArcNetwork.testnet ? 'testnet' : 'mainnet',
    now: () => new Date(),
    // Stage C paid work is off unless X_INTENTS_SHADOW_ENRICH or X_INTENTS_RECHECK is true.
    config: { ...jobConfig(), shadow: shadowConfig() },
    store: {
      lastRunStartedAt, grokCallsToday, startRun, takeGrokSlot, giveBackGrokSlot, finishRun, expireOldDrafts, liveIntentQuestions, livePriceIntents,
      intentsForEquivalence, insertIntentDrafts, liveIntentsForRescore, recordObservation, recordActivityState, xIntentsSchemaReady,
      draftsMissingCounterCase, setCounterCase, latestRun, scanRunDrafts, claimResearch, saveResearch, openDayRow, recentRuns,
    },
    scanGroup: (group, control) => scanGroup(group, control),
    checkVenues: (candidate) => checkVenues(candidate),
    writeCounterCase: (candidate, control) => writeCounterCase(candidate, control),
    shadow: {
      extractDebate: (candidate, control) => extractDebate(candidate, control),
      checkSource: (candidate, control) => checkSource(candidate, control),
      reviewDraft: (candidate, ctx, control, validate) => reviewDraft(candidate, ctx, { ...control, validate }),
      sampleBaseline: (topics, control) => sampleBaseline(topics, control),
      recheckIntent: (intent, control) => recheckIntent(intent, control),
    },
    // Records every Grok attempt (migration 017); limits apply only with X_INTENTS_BUDGET_ENFORCE=true.
    budget: xIntentsBudget(arcChain.id),
  });
}

export async function GET(request: Request) { return run(request); }
export async function POST(request: Request) { return run(request); }
