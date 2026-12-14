/**
 * X Intents independent review (V2 Stage C, spec phase 9), the call: one no-search Grok call (tokens only) per draft,
 * and at most one rewrite. A rewrite that passes `checkRewrite` is reviewed once more and that review decides; asking
 * for a second rewrite ends at WATCHLIST. At most two calls per draft. Never throws.
 *
 * The job calls it for shortlisted drafts when X_INTENTS_SHADOW_ENRICH is true; every attempt goes through the job's budget gate (call cap and hold, low priority).
 */
import { checkRewrite, parseReview, reviewPrompt, type Review, type ReviewContext, type ReviewDecision } from '@/lib/x-intents-review-assess';
import type { ValidateOptions } from '@/lib/x-intents-rules';
import type { RawIntentCandidate } from '@/lib/x-intents-types';
import { parseResponsesOutput, xaiModel, xaiPost, type AttemptGate, type XaiUsageReporter } from '@/lib/xai';

export type AskInput = {
  prompt: string; signal?: AbortSignal; onAttempt?: () => void; onUsage?: XaiUsageReporter; useBackupKey?: boolean; beforeAttempt?: AttemptGate;
};
export type AskFn = (input: AskInput) => Promise<{ text: string; model: string | null }>;

/** A Grok call with no search tools: billed for tokens only. */
export const grokAsk: AskFn = async (input) => {
  const json = await xaiPost('/responses', { model: xaiModel(), input: [{ role: 'user', content: input.prompt }] }, undefined, {
    signal: input.signal, onAttempt: input.onAttempt, onUsage: input.onUsage, useBackupKey: input.useBackupKey, beforeAttempt: input.beforeAttempt,
  });
  const { text } = parseResponsesOutput(json);
  if (!text) throw new Error('Grok returned no answer text');
  return { text, model: json?.model ? String(json.model) : xaiModel() };
};

export type ReviewDeps = {
  ask?: AskFn; signal?: AbortSignal; onAttempt?: () => void; onUsage?: XaiUsageReporter; beforeAttempt?: AttemptGate;
  /** For the full validation a rewrite must pass. */
  validate: ValidateOptions;
};
export type ReviewOutcome =
  | {
    ok: true; first: Review; second: Review | null; calls: number; final: ReviewDecision | 'INCOMPLETE';
    /** Present when the first review asked for a rewrite: the checked candidate, or why it was refused. */
    rewrite: { candidate: RawIntentCandidate | null; refused: string[] } | null;
    note?: string;
  }
  | { ok: false; error: string; calls: number };

export async function reviewDraft(c: RawIntentCandidate, ctx: ReviewContext, deps: ReviewDeps): Promise<ReviewOutcome> {
  const ask = deps.ask ?? grokAsk;
  let calls = 0;
  const run = async (candidate: RawIntentCandidate): Promise<Review | string> => {
    calls += 1;
    const res = await ask({ prompt: reviewPrompt(candidate, ctx), signal: deps.signal, onAttempt: deps.onAttempt, onUsage: deps.onUsage, beforeAttempt: deps.beforeAttempt, useBackupKey: true });
    const parsed = parseReview(String(res.text ?? ''), ctx, candidate);
    return 'review' in parsed ? parsed.review : parsed.error;
  };
  try {
    const first = await run(c);
    if (typeof first === 'string') return { ok: false, error: first, calls };
    if (first.final !== 'REWRITE') return { ok: true, first, second: null, rewrite: null, final: first.final, calls };
    const checked = checkRewrite(c, first.rewrite, deps.validate);
    if (!checked.ok) return { ok: true, first, second: null, rewrite: { candidate: null, refused: checked.reasons }, final: 'REWRITE', calls };
    const rewrite = { candidate: checked.candidate, refused: [] };
    let second: Review | string;
    try {
      second = await run(checked.candidate);
    } catch (error) {
      second = error instanceof Error ? error.message : String(error);
    }
    if (typeof second === 'string') return { ok: true, first, second: null, rewrite, final: 'REWRITE', calls, note: `second review failed: ${second}` };
    return { ok: true, first, second, rewrite, final: second.final === 'REWRITE' ? 'WATCHLIST' : second.final, calls };
  } catch (error) {
    return { ok: false, error: `review failed: ${error instanceof Error ? error.message : String(error)}`, calls };
  }
}
