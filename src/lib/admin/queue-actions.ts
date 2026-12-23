import { activeArcNetwork } from '@/lib/arc-network';
import { arcChain } from '@/lib/contracts';
import { getLiveMarketIntelligence } from '@/lib/markets/liveMarketAggregator';
import { decideCandidate, expireStale, getCandidate, queueCandidates, retryFailed, type PromotionCandidate } from '@/lib/markets/promotion-queue';
import type { NetworkId } from '@/lib/networks';
import { decideDraft, generateDrafts, getDraft, rejectExpiredDrafts } from '@/lib/trend-drafts';
import { creationTarget } from '@/lib/v2-creation-target';
import { applyEdits, editRefusal, isIntentId, parseDecideBody, type IntentEditInput } from '@/lib/x-intents-decide';
import { buildIntentMarket, intentCloseTime, intentInitialLiquidity } from '@/lib/x-intents-publish';
import { validateWording } from '@/lib/x-intents-rules';
import { settlementReview } from '@/lib/x-intents-settlement-review';
import { priceTermsConflicts } from '@/lib/x-intents-source-terms';
import { decideIntent, getIntent, ladderSteps } from '@/lib/x-intents-store';
import type { XIntent } from '@/lib/x-intents-types';
import { outcomeWindowProblem } from '@/lib/x-intents-window';
import { xaiConfigured } from '@/lib/xai';
import { ActionRefused, type ActionHandler, type Payload } from './action-types';
import { canonicalJson } from './webauthn';

/**
 * Creation queue actions: X Intents, price drafts and venue promotions. None of them sends a transaction. An approval
 * only marks the row, exactly as the old operator pages did, and the existing publish jobs create the market.
 */
const NOT_WAITING = 'Intent not found, already decided, or older than 12 hours';
const done = (message: string) => ({ status: 'done' as const, message });
const usdc = (units: string) => `${Number(units) / 1e6} USDC`;

function idOf(input: Payload, what: string): string {
  if (typeof input.id !== 'string' || !input.id || input.id.length > 200) throw new ActionRefused(`Invalid ${what} id`, 400);
  return input.id;
}

/** Refuses when what `prepare` would build now differs from what the owner signed. */
export function assertUnchanged(signed: Payload, current: Payload, what: string): void {
  if (canonicalJson(signed) !== canonicalJson(current)) throw new ActionRefused(`${what} changed since you confirmed it. Review it and confirm again.`);
}

/** The seed setting a publish job will use, in raw units. A bad setting refuses the approval instead of failing later. */
function seedUnits(name?: string): string {
  const seed = intentInitialLiquidity(process.env, name);
  if (!seed.ok) throw new ActionRefused(seed.error, 503);
  return seed.amount.toString();
}

async function intentRow(id: string): Promise<XIntent> {
  if (!isIntentId(id)) throw new ActionRefused('Invalid intent id', 400);
  const intent = await getIntent(arcChain.id, id);
  if (!intent || intent.status !== 'draft') throw new ActionRefused(NOT_WAITING);
  return intent;
}

/**
 * Every check an approval needs, on the stored rows: the outcome window (a draft can wait too long or be edited out of
 * it), edited wording (it goes into termsHash, so it passes the same text checks as a scanned draft), a price market's
 * terms against the oracle, and settlement conflicts by severity for every ladder step.
 */
async function checkedApproval(network: NetworkId, input: Payload): Promise<{ intent: XIntent; steps: XIntent[]; edits: IntentEditInput; acknowledged: boolean }> {
  const parsed = parseDecideBody({ decision: 'approved', edits: input.edits, acknowledgeConflict: input.acknowledged });
  if (!parsed.ok) throw new ActionRefused(parsed.error, 400);
  const intent = await intentRow(idOf(input, 'intent'));
  if (network === 'mainnet' && intent.kind === 'word_watch') throw new ActionRefused('Word-watch markets are not offered on mainnet at launch', 400);
  const edited = applyEdits(intent, parsed.edits);
  const close = intentCloseTime(edited);
  const issue = outcomeWindowProblem(close === null ? Number.NaN : close * 1000, Date.now());
  if (issue) throw new ActionRefused('This intent is outside the outcome window', 400, { reasons: [issue] });
  if (Object.keys(parsed.edits).length) {
    const refusal = editRefusal(intent, parsed.edits);
    if (refusal) throw new ActionRefused(refusal, 400);
    const check = validateWording(edited, { network: activeArcNetwork.id });
    if (!check.ok) throw new ActionRefused('The edited wording does not pass the checks', 400, { reasons: check.reasons });
  }
  if (intent.kind === 'price') {
    const clashes = priceTermsConflicts(edited);
    if (clashes.length) throw new ActionRefused('The price wording does not match the oracle terms', 400, { reasons: clashes });
  }
  const stored = intent.ladderId ? await ladderSteps(arcChain.id, intent.ladderId) : [];
  const steps = stored.length ? stored : [intent];
  const reviews = steps.map((s) => ({ s, r: settlementReview(s, s.id === intent.id ? parsed.edits : {}) }));
  const label = (s: XIntent, c: string) => (s.ladderStep ? `step ${s.ladderStep}: ${c}` : c);
  const blocking = reviews.flatMap(({ s, r }) => r.blocking.map((c) => label(s, c)));
  if (blocking.length) {
    throw new ActionRefused('This draft contradicts its settlement terms. Correct the wording or reject it: it cannot be approved as it is.', 409, { reasons: blocking, blocking: true });
  }
  const warnings = reviews.flatMap(({ s, r }) => r.warnings.map((c) => label(s, c)));
  // Plan 6.1 (M5): a mainnet market needs a review with no warning at all, so there is nothing to acknowledge there.
  if (warnings.length && network === 'mainnet') {
    throw new ActionRefused('This draft has settlement warnings, so it cannot be approved for mainnet.', 409, { reasons: warnings, blocking: true });
  }
  if (warnings.length && parsed.acknowledgeConflict !== true) {
    throw new ActionRefused('This draft has settlement warnings. Review them and confirm before approving.', 409, { reasons: warnings, needsAcknowledgement: true });
  }
  return { intent, steps, edits: parsed.edits, acknowledged: warnings.length > 0 };
}

const approveIntent: ActionHandler = {
  waits: true,
  async prepare(network, input) {
    const { intent, steps, edits, acknowledged } = await checkedApproval(network, input);
    const seed = seedUnits();
    const target = creationTarget();
    const markets = steps.map((s) => {
      const built = buildIntentMarket(s.id === intent.id ? applyEdits(s, edits) : s, new Date(), { target, initialLiquidity: BigInt(seed) });
      if (!built.ok) throw new ActionRefused(`This draft could not be published: ${built.error}`);
      return { intentId: s.id, marketId: built.market.marketId, termsHash: built.market.termsHash, question: built.market.question, closeTime: Number(built.market.closeTime) };
    });
    return {
      payload: { id: intent.id, unit: intent.ladderId ?? intent.id, edits: { ...edits }, acknowledged, seedUnits: seed, markets },
      summary: [
        ...markets.flatMap((m): [string, string][] => [
          ['Question', m.question], ['Closes', new Date(m.closeTime * 1000).toISOString()], ['Terms hash', m.termsHash],
        ]),
        ['Seed liquidity', `${usdc(seed)} per market`],
        ...(acknowledged ? [['Settlement warnings', 'Reviewed and accepted'] as [string, string]] : []),
      ],
    };
  },
  target: (p) => `intent:${String(p.unit)}`,
  async run(network, payload) {
    assertUnchanged(payload, (await approveIntent.prepare(network, payload)).payload, 'The draft or its seed setting');
    let changed: number;
    try {
      changed = await decideIntent(arcChain.id, String(payload.id), 'approved', payload.edits as IntentEditInput);
    } catch (error) {
      if ((error as { code?: string } | null)?.code === '23505') {
        throw new ActionRefused('That question is already live on this network. Change the wording or reject.');
      }
      throw new ActionRefused('The decision could not be saved. Try again.', 503);
    }
    if (!changed) throw new ActionRefused(NOT_WAITING);
    return done(`Approved ${changed} intent${changed === 1 ? '' : 's'}. The hourly publish job creates the market.`);
  },
};

const rejectIntent: ActionHandler = {
  waits: false,
  async prepare(_network, input) {
    const intent = await intentRow(idOf(input, 'intent'));
    return { payload: { id: intent.id, unit: intent.ladderId ?? intent.id }, summary: [['Reject', intent.question], ...(intent.ladderId ? [['Ladder', 'Every step'] as [string, string]] : [])] };
  },
  target: (p) => `intent:${String(p.unit)}`,
  async run(_network, payload) {
    const changed = await decideIntent(arcChain.id, String(payload.id), 'rejected');
    if (!changed) throw new ActionRefused(NOT_WAITING);
    return done(`Rejected ${changed} intent${changed === 1 ? '' : 's'}.`);
  },
};

async function draftRow(input: Payload) {
  const draft = await getDraft(idOf(input, 'draft'));
  if (!draft || draft.status !== 'draft') throw new ActionRefused('Draft not found or already decided');
  return draft;
}

const approveDraft: ActionHandler = {
  waits: true,
  async prepare(_network, input) {
    const d = await draftRow(input);
    if (d.expired) throw new ActionRefused('This draft is older than 12 hours. Ask for fresh ideas.');
    const seed = seedUnits('ARCSIGNAL_V2_CRYPTO_INITIAL_LIQUIDITY_USDC');
    return {
      payload: { id: d.id, symbol: d.symbol, threshold: d.threshold, horizonHours: d.horizonHours, seedUnits: seed },
      summary: [
        ['Question', `Will ${d.symbol} be at or above $${d.threshold.toLocaleString('en-US')} in ${d.horizonHours}h?`],
        ['Close time', 'Set by the market job when it publishes'], ['Seed liquidity', usdc(seed)],
      ],
    };
  },
  target: (p) => `draft:${String(p.id)}`,
  async run(network, payload) {
    assertUnchanged(payload, (await approveDraft.prepare(network, payload)).payload, 'The draft or its seed setting');
    if (!await decideDraft(String(payload.id), 'approved')) throw new ActionRefused('Draft not found or already decided');
    return done('Approved. The next market job publishes it.');
  },
};

const rejectDraft: ActionHandler = {
  waits: false,
  async prepare(_network, input) {
    const d = await draftRow(input);
    return { payload: { id: d.id }, summary: [['Reject', `${d.symbol} at $${d.threshold.toLocaleString('en-US')}`]] };
  },
  target: (p) => `draft:${String(p.id)}`,
  async run(_network, payload) {
    if (!await decideDraft(String(payload.id), 'rejected')) throw new ActionRefused('Draft not found or already decided');
    return done('Rejected.');
  },
};

const rejectExpired: ActionHandler = {
  waits: false,
  prepare: async () => ({ payload: {}, summary: [['Reject', 'Every price draft older than 12 hours']] }),
  target: () => 'drafts:expired',
  run: async () => done(`Rejected ${await rejectExpiredDrafts()} expired draft(s).`),
};

const generate: ActionHandler = {
  waits: false,
  async prepare() {
    if (!xaiConfigured()) throw new ActionRefused('XAI_API_KEY is not configured', 503);
    return { payload: {}, summary: [['Ask Grok', 'New price ideas from X. This is one paid xAI call.']] };
  },
  target: () => 'drafts:generate',
  async run() {
    const { stored, rejected } = await generateDrafts();
    return done(`Grok drafted ${stored.length} new idea(s).${rejected.length ? ` Skipped: ${rejected.join('; ')}` : ''}`);
  },
};

/** The seed promote-live-markets adds per market: ARCSIGNAL_V2_EXTERNAL_INITIAL_LIQUIDITY_USDC, 25 when unset. */
export function promotionSeedUnits(): string {
  const parsed = Number(process.env.ARCSIGNAL_V2_EXTERNAL_INITIAL_LIQUIDITY_USDC || 25);
  if (!Number.isFinite(parsed) || parsed < 0) throw new ActionRefused('ARCSIGNAL_V2_EXTERNAL_INITIAL_LIQUIDITY_USDC is not a valid amount', 503);
  return String(Math.round(parsed * 1_000_000));
}

async function candidateRow(input: Payload, status: 'queued' | 'failed') {
  const c = await getCandidate(idOf(input, 'candidate'));
  if (!c || c.status !== status) throw new ActionRefused(status === 'queued' ? 'Candidate not found or already decided' : 'Candidate not found or not failed');
  return c;
}

const promotionTarget = (p: Payload) => `promotion:${String(p.id)}`;

/**
 * What an approval is bound to: the terms and the venues matched, not the row version. The queue refresh rewrites prices
 * and updated_at every 5 minutes, so a version pin could never survive the 10 minute wait.
 */
async function promotionTerms(input: Payload): Promise<{ c: PromotionCandidate; payload: Payload; seed: string }> {
  const c = await candidateRow(input, 'queued');
  if (c.quality.blocked) throw new ActionRefused('A quality check blocks this candidate');
  const seed = promotionSeedUnits();
  const venues = c.otherVenues.map((v) => `${v.liveMarketId} ${v.question ?? ''}`.trim()).sort();
  return { c, seed, payload: {
    id: c.id, question: c.question, sourceUrl: c.sourceUrl, closeTime: c.closeTime, resolutionSource: c.resolutionSource, venues,
    confirmMatch: input.confirmMatch === true, seedUnits: seed,
  } };
}

const approvePromotion: ActionHandler = {
  waits: true,
  async prepare(_network, input) {
    const { c, payload, seed } = await promotionTerms(input);
    // The owner decides on what is on the screen (prices, other venues, quality checks), so a stale page is refused here.
    if (!c.updatedAt || input.seenUpdatedAt !== c.updatedAt) throw new ActionRefused('This candidate changed since you loaded it. Reload and review it again.');
    return {
      payload,
      summary: [
        ['Question', c.question], ['Source', c.sourceUrl], ['Closes', c.closeTime ?? 'unknown'], ['Seed liquidity', usdc(seed)],
        ...(c.otherVenues.length ? [['Same question on the other venues', input.confirmMatch === true ? 'Confirmed' : 'Not confirmed'] as [string, string]] : []),
      ],
    };
  },
  target: promotionTarget,
  async run(_network, payload) {
    const { c, payload: current } = await promotionTerms(payload);
    assertUnchanged(payload, current, 'The candidate or its seed setting');
    // Pinned to the row just compared, so a refresh between the two statements refuses instead of slipping through.
    const ok = await decideCandidate(c.id, 'approved', { confirmMatch: payload.confirmMatch === true, seenUpdatedAt: c.updatedAt });
    if (!ok) throw new ActionRefused('Candidate not found, already decided, changed since you loaded it, blocked by a quality check, or closing within 24 hours');
    return done('Approved. The next promotion job checks the venue again and creates the market.');
  },
};

const rejectPromotion: ActionHandler = {
  waits: false,
  async prepare(_network, input) {
    const c = await candidateRow(input, 'queued');
    return { payload: { id: c.id }, summary: [['Reject', c.question]] };
  },
  target: promotionTarget,
  async run(_network, payload) {
    if (!await decideCandidate(String(payload.id), 'rejected')) throw new ActionRefused('Candidate not found or already decided');
    return done('Rejected.');
  },
};

const retryPromotion: ActionHandler = {
  waits: true,
  async prepare(_network, input) {
    const c = await candidateRow(input, 'failed');
    const seed = promotionSeedUnits();
    return { payload: { id: c.id, question: c.question, sourceUrl: c.sourceUrl, seedUnits: seed }, summary: [['Try again', c.question], ['Last error', c.lastError ?? 'none'], ['Seed liquidity', usdc(seed)]] };
  },
  target: promotionTarget,
  async run(network, payload) {
    assertUnchanged(payload, (await retryPromotion.prepare(network, payload)).payload, 'The candidate or its seed setting');
    if (!await retryFailed(String(payload.id))) throw new ActionRefused('Candidate not found or not failed');
    return done('Approved again. The next promotion job tries it.');
  },
};

const refreshPromotions: ActionHandler = {
  waits: false,
  prepare: async () => ({ payload: {}, summary: [['Refresh', 'Read the venues and queue new candidates']] }),
  target: () => 'promotions:refresh',
  async run() {
    const queued = await queueCandidates((await getLiveMarketIntelligence()).markets);
    return done(`Queued or refreshed ${queued} candidate(s); ${await expireStale()} expired.`);
  },
};

export const QUEUE_HANDLERS: Record<string, ActionHandler> = {
  'intent.approve': approveIntent,
  'intent.reject': rejectIntent,
  'draft.approve': approveDraft,
  'draft.reject': rejectDraft,
  'draft.reject-expired': rejectExpired,
  'draft.generate': generate,
  'promotion.approve': approvePromotion,
  'promotion.reject': rejectPromotion,
  'promotion.retry': retryPromotion,
  'promotion.refresh': refreshPromotions,
};
