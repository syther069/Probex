/**
 * X Intents source check (V2 Stage C, spec phase 10), the call: one web-only Grok call per event or Word Watch draft.
 * Price drafts make no call: the CoinGecko oracle settles them and the named page is display only. Never throws.
 * One check can serve every step of a ladder (same source and rule shape) once wired.
 *
 * The job calls it for shortlisted drafts when X_INTENTS_SHADOW_ENRICH is true; every attempt goes through the job's budget gate (call cap and hold, low priority).
 */
import { parseSourceCheck, sourceCheckPrompt, type SourceCheck } from '@/lib/x-intents-source-terms';
import type { ScanDeps } from '@/lib/x-intents-scan';
import type { RawIntentCandidate } from '@/lib/x-intents-types';
import { grokSearch as defaultGrokSearch } from '@/lib/xai';

export type SourceCheckResult =
  | { ok: true; check: SourceCheck; model: string | null }
  | { ok: true; check: null; skipped: string }
  | { ok: false; error: string };

export async function checkSource(c: RawIntentCandidate, deps: ScanDeps = {}): Promise<SourceCheckResult> {
  if (c.kind === 'price') return { ok: true, check: null, skipped: 'settled by the CoinGecko oracle; no source check needed' };
  const search = deps.grokSearch ?? defaultGrokSearch;
  try {
    const result = await search({
      prompt: sourceCheckPrompt(c), sources: ['web'], maxTurns: 2, now: deps.now,
      signal: deps.signal, onAttempt: deps.onAttempt, onUsage: deps.onUsage, beforeAttempt: deps.beforeAttempt, useBackupKey: true,
    });
    return { ok: true, check: parseSourceCheck(String(result.text ?? ''), result.citations ?? [], c), model: result.model ?? null };
  } catch (error) {
    return { ok: false, error: `source check failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}
