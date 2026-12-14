/**
 * X Intents 7-day baseline sample (V2 Stage C, spec 2.2), the call: one x-only Grok call per group for the topics a
 * scan already found, so `windowCounts` has posts that reach back past the last few hours. Never throws.
 *
 * The job calls it once per group for the shortlist when X_INTENTS_SHADOW_ENRICH is true; every attempt goes through the job's budget gate (call cap and hold, low priority).
 */
import type { ScanDeps } from '@/lib/x-intents-scan';
import { baselinePrompt, parseBaseline } from '@/lib/x-intents-windows';
import { grokSearch as defaultGrokSearch } from '@/lib/xai';

export type BaselineResult = { ok: true; posts: Map<number, { url: string }[]>; model: string | null } | { ok: false; error: string };

export async function sampleBaseline(topics: { topic: string; question: string }[], deps: ScanDeps = {}): Promise<BaselineResult> {
  if (!topics.length) return { ok: true, posts: new Map(), model: null };
  const search = deps.grokSearch ?? defaultGrokSearch;
  const now = deps.now ?? new Date();
  try {
    const result = await search({
      prompt: baselinePrompt(topics, now), sources: ['x'], lookbackDays: 7, maxTurns: 3, now,
      signal: deps.signal, onAttempt: deps.onAttempt, onUsage: deps.onUsage, beforeAttempt: deps.beforeAttempt, useBackupKey: true,
    });
    return { ok: true, posts: parseBaseline(String(result.text ?? ''), result.citations ?? [], topics.length), model: result.model ?? null };
  } catch (error) {
    return { ok: false, error: `baseline sample failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}
