import { NextResponse } from 'next/server';
import { activeArcNetwork } from '@/lib/arc-network';
import { arcChain } from '@/lib/contracts';
import { authorizeCronRequest } from '@/lib/cron-auth';
import { xaiConfigured } from '@/lib/xai';
import { xIntentsBudget } from '@/lib/x-intents-budget';
import { jobConfig, runXIntents } from '@/lib/x-intents-job';
import { scanGroup, writeCounterCase } from '@/lib/x-intents-scan';
import {
  draftsMissingCounterCase, expireOldDrafts, finishRun, grokCallsToday, insertIntentDrafts, intentsForEquivalence, lastRunStartedAt, liveIntentQuestions, livePriceIntents,
  liveIntentsForRescore, setCounterCase, startRun, recordObservation, recordActivityState, xIntentsSchemaReady,
} from '@/lib/x-intents-store';
import { checkVenues } from '@/lib/x-intents-venue';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
// Three Grok scans run in parallel (about 2 minutes each, aborted at 200 s), then counter-cases in parallel: none starts
// after 230 s and every Grok request is aborted at 255 s, so drafts are stored and the run log closed before 300 s.
export const maxDuration = 300;

/**
 * Scheduled: X Intents scan (plan T5). Grok drafts YES/NO markets from X; they wait for an operator at /ops/intents.
 * This route only drafts and signs nothing (read-only cron secret). Publishing is a separate route.
 */
async function run(request: Request) {
  const authorization = authorizeCronRequest(request);
  if (!authorization.ok) return authorization.response;
  if (process.env.ENABLE_X_INTENTS !== 'true') return NextResponse.json({ skipped: true, reason: 'ENABLE_X_INTENTS is not true' });
  if (!xaiConfigured(true)) return NextResponse.json({ error: 'XAI_API_KEY is not configured' }, { status: 503 });
  try {
    const result = await runXIntents({
      chainId: arcChain.id,
      network: activeArcNetwork.testnet ? 'testnet' : 'mainnet',
      now: () => new Date(),
      config: jobConfig(),
      store: {
        lastRunStartedAt, grokCallsToday, startRun, finishRun, expireOldDrafts, liveIntentQuestions, livePriceIntents, intentsForEquivalence, insertIntentDrafts,
        liveIntentsForRescore, recordObservation, recordActivityState, xIntentsSchemaReady, draftsMissingCounterCase, setCounterCase,
      },
      scanGroup: (group, control) => scanGroup(group, control),
      checkVenues: (candidate) => checkVenues(candidate),
      writeCounterCase: (candidate, control) => writeCounterCase(candidate, control),
      // Records every Grok attempt (migration 017); limits apply only with X_INTENTS_BUDGET_ENFORCE=true.
      budget: xIntentsBudget(arcChain.id),
    });
    if (result.skipped?.startsWith('Budget')) console.warn(`X Intents run skipped: ${result.skipped}`);
    return NextResponse.json(result);
  } catch (error) {
    console.error('X Intents run failed:', error);
    return NextResponse.json({ error: 'X Intents run failed', message: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

export async function GET(request: Request) { return run(request); }
export async function POST(request: Request) { return run(request); }
