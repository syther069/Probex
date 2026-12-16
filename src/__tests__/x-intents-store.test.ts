import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NewIntentDraft } from '@/lib/x-intents-types';

// Every tagged-template call is recorded; each call takes the next queued result (or [] when the queue is empty).
const calls: { text: string; values: unknown[] }[] = [];
let results: Record<string, unknown>[][] = [];
/** Each sql.transaction([...]) call: how many statements it carried. */
const transactions: number[] = [];
vi.mock('@/lib/db', () => ({
  getSql: () => Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ text: strings.join('?').replace(/\s+/g, ' ').trim(), values });
      return Promise.resolve(results.shift() ?? []);
    },
    { transaction: (queries: Promise<unknown>[]) => { transactions.push(queries.length); return Promise.all(queries); } },
  ),
}));

import {
  approvedIntentsToPublish, decideIntent, expireOldDrafts, insertIntentDrafts, intentsForEquivalence, listIntents, liveIntentQuestions, livePriceIntents,
  markIntentsFailed, markIntentsFailedEach, markIntentsPublished, ladderMembers, ladderSteps, recordObservation, recordActivityState, xIntentsSchemaReady, leanOf, getIntent,
  finishRun, grokCallsToday, lastRunStartedAt, takeGrokSlot, giveBackGrokSlot, liveIntentsForRescore, startRun, draftsMissingCounterCase, setCounterCase,
  latestRun, scanRunDrafts, claimResearch, saveResearch, openDayRow, dayRowId, recentRuns,
} from '@/lib/x-intents-store';

const CHAIN = 5042002;

beforeEach(() => { calls.length = 0; results = []; transactions.length = 0; });

const draft = (over: Partial<NewIntentDraft> = {}): NewIntentDraft => ({
  chainId: CHAIN, group: 'world', kind: 'event', category: 'POLITICS', ladderId: null, ladderStep: null,
  topic: 'Shutdown talks', question: 'Will OPM report federal offices closed on 2026-12-12?',
  rule: 'YES if the OPM operating status page shows closed for 2026-12-12.', ifUnclear: 'NO',
  deadline: '2026-12-12', deadlineTime: null, sourceName: 'OPM', sourceUrl: 'https://www.opm.gov/policy-data-oversight/snow-dismissal-procedures/current-status/',
  symbol: null, threshold: null, watchWord: null, heat: 62.5, heatFlags: ['spike'], xLean: 0.4, xLeanState: 'available', approxPosts: 1200,
  venue: null, counterCase: null, citations: [{ url: 'https://x.com/a/status/1', title: null, kind: 'x' }], counterCitations: [], evidence: null, model: 'grok-4',
  ...over,
});

/** A row as the driver returns it: bigint and numeric as strings, timestamps as Date. */
const row = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'i1', chain_id: String(CHAIN), status: 'draft', grp: 'markets', kind: 'price', category: 'CRYPTO',
  ladder_id: 'L1', ladder_step: 2, topic: 'BTC 100k', question: 'Will BTC be at or above $100,000?', rule: 'r', if_unclear: 'NO',
  deadline: '2026-12-31', deadline_time: new Date('2026-12-31T16:00:00Z'), source_name: 'CoinGecko', source_url: 'https://www.coingecko.com',
  symbol: 'BTC', threshold: '100000', watch_word: null, heat: '71.2', heat_flags: ['coordinated'], peak_heat: '80', x_lean: '0.55',
  approx_posts: 3400, venue: { venue: 'kalshi', url: 'https://kalshi.com/x', title: 't', yesPrice: 0.4 }, counter_case: 'c',
  citations: [], model: 'grok-4', created_at: new Date('2026-12-05T10:00:00Z'), decided_at: null, published_market_id: null, error: null,
  ...over,
});

describe('row mapping', () => {
  it('maps a stored row to XIntent with numbers, ISO times and nulls kept', async () => {
    results = [[row()]];
    const [it0] = await listIntents(CHAIN, { limit: 10 });
    expect(it0).toEqual({
      id: 'i1', chainId: CHAIN, status: 'draft', group: 'markets', kind: 'price', category: 'CRYPTO', ladderId: 'L1', ladderStep: 2,
      topic: 'BTC 100k', question: 'Will BTC be at or above $100,000?', rule: 'r', ifUnclear: 'NO', deadline: '2026-12-31',
      deadlineTime: '2026-12-31T16:00:00.000Z', sourceName: 'CoinGecko', sourceUrl: 'https://www.coingecko.com', symbol: 'BTC',
      threshold: 100000, watchWord: null, heat: 71.2, heatFlags: ['coordinated'], peakHeat: 80, xLean: 0.55, approxPosts: 3400,
      xLeanState: 'available', venue: { venue: 'kalshi', url: 'https://kalshi.com/x', title: 't', yesPrice: 0.4 }, counterCase: 'c', citations: [],
      counterCitations: [], evidence: null, activityState: null, lastObservedAt: null, lastVerifiedAt: null, lastVerifyFailedAt: null, heatHistory: [],
      model: 'grok-4', createdAt: '2026-12-05T10:00:00.000Z', decidedAt: null, publishedMarketId: null, error: null,
    });
  });

  it('keeps null threshold and ladder step as null, not 0', async () => {
    results = [[row({ threshold: null, ladder_step: null, ladder_id: null, venue: null, heat_flags: null, citations: null })]];
    const [it0] = await listIntents(CHAIN, { limit: 10 });
    expect(it0.threshold).toBeNull();
    expect(it0.ladderStep).toBeNull();
    expect(it0.ladderId).toBeNull();
    expect(it0.venue).toBeNull();
    expect(it0.heatFlags).toEqual([]);
    expect(it0.citations).toEqual([]);
  });
});

describe('insertIntentDrafts', () => {
  it('writes the whole batch in one transaction, so a bad row cannot leave half of it stored', async () => {
    results = [[row({ id: 'a' })], [row({ id: 'b' })]];
    const stored = await insertIntentDrafts(CHAIN, [draft(), draft({ question: 'Second?' })]);
    expect(transactions).toEqual([2]);
    expect(stored.map((s) => s.id)).toEqual(['a', 'b']);
  });

  it('clamps approx_posts to a non-negative safe integer (Grok can say "5B")', async () => {
    await insertIntentDrafts(CHAIN, [draft({ approxPosts: 5e18 }), draft({ question: 'Neg?', approxPosts: -3 }), draft({ question: 'NaN?', approxPosts: Number.NaN })]);
    expect(calls[0].values).toContain(Number.MAX_SAFE_INTEGER);
    expect(calls[1].values).toContain(0);
    expect(calls[2].values).toContain(0);
  });

  it('stores each draft as status draft with peak_heat = heat, skipping duplicates', async () => {
    results = [[row({ id: 'stored' })], []];
    const stored = await insertIntentDrafts(CHAIN, [draft(), draft({ question: 'Dup?' })]);
    expect(calls).toHaveLength(2);
    expect(stored.map((s) => s.id)).toEqual(['stored']);
    const c = calls[0];
    expect(c.text).toMatch(/^insert into x_intents/);
    expect(c.text).toMatch(/'draft'/);
    expect(c.text).toMatch(/on conflict do nothing returning \*/);
    expect(c.values).toContain(CHAIN);
    // heat is passed twice: once for heat, once for peak_heat.
    expect(c.values.filter((v) => v === 62.5)).toHaveLength(2);
    expect(c.values).toContain(JSON.stringify(['spike']));
    expect(c.values).toContain(JSON.stringify([{ url: 'https://x.com/a/status/1', title: null, kind: 'x' }]));
    // No venue match is stored as SQL NULL, not the JSON value null.
    expect(c.values).not.toContain(JSON.stringify(null));
    expect(c.values[0]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('uses the chainId argument, not the one on the draft', async () => {
    await insertIntentDrafts(CHAIN, [draft({ chainId: 1 })]);
    expect(calls[0].values).toContain(CHAIN);
    expect(calls[0].values).not.toContain(1);
  });

  it('does nothing for an empty list', async () => {
    expect(await insertIntentDrafts(CHAIN, [])).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

describe('listIntents', () => {
  it('filters by chain, and by status when given', async () => {
    await listIntents(CHAIN, { status: 'draft', limit: 20 });
    expect(calls[0].text).toMatch(/where chain_id = \? and status = \?/);
    expect(calls[0].values).toEqual([CHAIN, 'draft', 20]);
    await listIntents(CHAIN, { limit: 20 });
    expect(calls[1].text).toMatch(/where chain_id = \? order by/);
    expect(calls[1].values).toEqual([CHAIN, 20]);
  });

  it('clamps the limit', async () => {
    await listIntents(CHAIN, { limit: 10_000 });
    expect(calls[0].values).toEqual([CHAIN, 500]);
  });
});

describe('decideIntent', () => {
  it('acts only on fresh drafts and on the whole ladder, scoped to the chain', async () => {
    results = [[{ id: 'a' }, { id: 'b' }, { id: 'c' }]];
    expect(await decideIntent(CHAIN, 'a', 'approved')).toBe(3);
    const { text, values } = calls[0];
    expect(text).toMatch(/^update x_intents set status = \?, decided_at = now\(\)/);
    expect(text).toMatch(/status = 'draft'/);
    expect(text).toMatch(/created_at > now\(\) - interval '12 hours'/);
    // The ladder lookup is chain scoped as well.
    expect(text).toMatch(/ladder_id = \(select ladder_id from x_intents where chain_id = \? and id = \?\)/);
    // Three chain filters: the rows, the ladder lookup and the whole-ladder guard.
    expect(text.match(/chain_id = \?/g)).toHaveLength(3);
    expect(values.filter((v) => v === CHAIN)).toHaveLength(3);
    expect(values).toContain('approved');
  });

  it('applies wording edits only to the row with that id', async () => {
    await decideIntent(CHAIN, 'a', 'approved', { question: 'New Q?', rule: 'New rule', ifUnclear: 'YES' });
    const { text, values } = calls[0];
    expect(text).toMatch(/question = case when id = \? then coalesce\(\?, question\) else question end/);
    expect(text).toMatch(/rule = case when id = \? then coalesce\(\?, rule\) else rule end/);
    expect(text).toMatch(/if_unclear = case when id = \? then coalesce\(\?, if_unclear\) else if_unclear end/);
    expect(values).toEqual(expect.arrayContaining(['New Q?', 'New rule', 'YES']));
  });

  it('marks the edited row\'s evidence with the edit time, so its stored score is shown as out of date', async () => {
    await decideIntent(CHAIN, 'a', 'approved', { rule: 'New rule' });
    const { text, values } = calls[0];
    expect(text).toMatch(/evidence = case when id = \? and \?::boolean and evidence is not null then evidence \|\| jsonb_build_object\('editedAt', now\(\)\) else evidence end/);
    expect(values).toContain(true);
    await decideIntent(CHAIN, 'a', 'approved');
    expect(calls[1].values).toContain(false);
  });

  it('passes null for missing edits so the stored wording is kept', async () => {
    await decideIntent(CHAIN, 'a', 'rejected');
    expect(calls[0].values).toContain('rejected');
    expect(calls[0].values.filter((v) => v === null)).toHaveLength(3);
  });

  it('returns 0 when nothing matched', async () => {
    expect(await decideIntent(CHAIN, 'gone', 'rejected')).toBe(0);
  });
});

describe('publish bookkeeping', () => {
  it('lists approved rows for the chain, oldest decision first, ladders together', async () => {
    results = [[row({ status: 'approved' })]];
    const rows = await approvedIntentsToPublish(CHAIN, 4);
    expect(rows[0].status).toBe('approved');
    expect(calls[0].text).toMatch(/where chain_id = \? and status = 'approved' order by decided_at asc, ladder_id, ladder_step limit \?/);
    expect(calls[0].values).toEqual([CHAIN, 4]);
  });
});

describe('ladder status moves together (pre-live audit 1.2)', () => {
  it('decides a ladder only when every one of its rows is still a fresh draft, so it never moves in part', async () => {
    await decideIntent(CHAIN, 'a', 'approved');
    const { text } = calls[0];
    expect(text).toMatch(/and not exists \(select 1 from x_intents o where o\.chain_id = \? and o\.ladder_id is not null and o\.ladder_id = x_intents\.ladder_id and \(o\.status <> 'draft' or o\.created_at <= now\(\) - interval '12 hours'\)\)/);
  });

  it('marks every step of a unit published in one statement, each with its own market id', async () => {
    results = [[{ id: 'a' }, { id: 'b' }]];
    expect(await markIntentsPublished(CHAIN, [{ intentId: 'a', marketId: '0x1' }, { intentId: 'b', marketId: '0x2' }])).toBe(2);
    expect(calls).toHaveLength(1);
    expect(calls[0].text).toMatch(/update x_intents x set status = 'published', published_market_id = v\.market_id, error = null from unnest\(\?::text\[\], \?::text\[\]\) as v\(id, market_id\) where x\.chain_id = \? and x\.id::text = v\.id and x\.status in \('approved', 'failed'\)/);
    expect(calls[0].values).toEqual([['a', 'b'], ['0x1', '0x2'], CHAIN]);
    expect(await markIntentsPublished(CHAIN, [])).toBe(0);
    expect(calls).toHaveLength(1);
  });

  it('marks every step of a unit failed in one statement, approved rows only, with a trimmed error', async () => {
    results = [[{ id: 'a' }, { id: 'b' }, { id: 'c' }]];
    expect(await markIntentsFailed(CHAIN, ['a', 'b', 'c'], 'x'.repeat(1000))).toBe(3);
    expect(calls).toHaveLength(1);
    expect(calls[0].text).toMatch(/set status = 'failed', error = \? where chain_id = \? and id::text = any\(\?::text\[\]\) and status = 'approved'/);
    expect((calls[0].values[0] as string).length).toBe(300);
    expect(calls[0].values.slice(1)).toEqual([CHAIN, ['a', 'b', 'c']]);
  });

  it('fails duplicate steps with their own reasons in one statement, approved rows only', async () => {
    results = [[{ id: 'a' }, { id: 'b' }]];
    expect(await markIntentsFailedEach(CHAIN, [{ intentId: 'a', error: 'dup' }, { intentId: 'b', error: 'x'.repeat(400) }])).toBe(2);
    expect(calls).toHaveLength(1);
    expect(calls[0].text).toMatch(/update x_intents x set status = 'failed', error = v\.error from unnest\(\?::text\[\], \?::text\[\]\) as v\(id, error\) where x\.chain_id = \? and x\.id::text = v\.id and x\.status = 'approved'/);
    expect(calls[0].values[0]).toEqual(['a', 'b']);
    expect((calls[0].values[1] as string[])[1]).toHaveLength(300);
  });

  it('reads every stored row of the given ladders, any status', async () => {
    results = [[{ id: 'a', ladder_id: 'L', ladder_step: 1, status: 'approved' }, { id: 'b', ladder_id: 'L', ladder_step: 2, status: 'failed' }]];
    const m = await ladderMembers(CHAIN, ['L']);
    expect(m.get('L')).toEqual([{ id: 'a', ladderStep: 1, status: 'approved' }, { id: 'b', ladderStep: 2, status: 'failed' }]);
    expect(calls[0].text).toMatch(/select id, ladder_id, ladder_step, status from x_intents where chain_id = \? and ladder_id::text = any\(\?::text\[\]\)/);
    expect((await ladderMembers(CHAIN, [])).size).toBe(0);
    expect(calls).toHaveLength(1);
  });
});

describe('call slots (independent audit, phase 6)', () => {
  it('takeGrokSlot: counts one attempt on the run row only while the day\'s total is under the cap, under the chain lock', async () => {
    results = [[], [{ id: 'r' }]];
    expect(await takeGrokSlot(CHAIN, 'r', 30)).toBe(true);
    // The lock and the conditional update are one transaction: overlapping passes cannot both take the last slot.
    expect(transactions).toEqual([2]);
    expect(calls[0].text).toMatch(/^select pg_advisory_xact_lock\(hashtext\(\?\)\)/);
    expect(calls[0].values).toEqual([`x-intents:${CHAIN}`]);
    expect(calls[1].text).toMatch(/update x_intents_runs set grok_calls = grok_calls \+ 1 where chain_id = \? and id = \?/);
    expect(calls[1].text).toMatch(/and \(select coalesce\(sum\(grok_calls\), 0\) from x_intents_runs where chain_id = \? and started_at >= date_trunc\('day'.*\) < \? returning id/);
    expect(calls[1].values).toEqual([CHAIN, 'r', CHAIN, 30]);
    results = [[], []];
    expect(await takeGrokSlot(CHAIN, 'r', 30)).toBe(false);
  });

  it('giveBackGrokSlot: takes one back, never below zero', async () => {
    results = [[{ id: 'r' }]];
    expect(await giveBackGrokSlot(CHAIN, 'r')).toBe(true);
    expect(calls[0].text).toMatch(/set grok_calls = greatest\(0, grok_calls - 1\) where chain_id = \? and id = \? returning id/);
  });
});

describe('enrich pass store (X_INTENTS_ENRICH_PASS)', () => {
  it('latestRun: the newest run row on the chain, or the run with the given id; unfinished as null', async () => {
    results = [[{ id: 'r', started_at: '2026-12-14T16:51:37.338Z', finished_at: null }]];
    expect(await latestRun(CHAIN)).toEqual({ id: 'r', startedAt: '2026-12-14T16:51:37.338Z', finishedAt: null });
    expect(calls[0].text).toMatch(/from x_intents_runs where chain_id = \? and id not like 'day:%' order by started_at desc limit 1/);
    expect(calls[0].values).toEqual([CHAIN]);
    results = [[]];
    expect(await latestRun(CHAIN, 'r9')).toBeNull();
    expect(calls[1].text).toMatch(/from x_intents_runs where chain_id = \? and id::text = \? limit 1/);
    expect(calls[1].values).toEqual([CHAIN, 'r9']);
  });

  it('scanRunDrafts: every row of that scan run by its id, older rows by when they were stored', async () => {
    const run = { id: 'r', startedAt: '2026-12-14T16:51:37.338Z', finishedAt: '2026-12-14T16:55:52.632Z' };
    await scanRunDrafts(CHAIN, run);
    expect(calls[0].text).toMatch(/where chain_id = \? and evidence is not null and \(evidence->>'scanRunId' = \? or \(evidence->>'scanRunId' is null and created_at >= \? and created_at <= \?\)\)/);
    expect(calls[0].text).not.toMatch(/status/);
    expect(calls[0].values).toEqual([CHAIN, 'r', run.startedAt, run.finishedAt]);
  });

  it('claimResearch: one conditional update that leases only free research on fresh drafts', async () => {
    results = [[]];
    const at = '2026-12-14T17:00:00.000Z';
    expect(await claimResearch(CHAIN, ['d1', 'd2'], { claimId: 'c1', passId: 'c1', scanRunId: 'r', at })).toEqual([]);
    expect(calls).toHaveLength(1);
    const t = calls[0].text;
    expect(t).toMatch(/set evidence = jsonb_set\(evidence, '\{research\}', coalesce\(evidence->'research', \?::jsonb\) \|\| \?::jsonb\s+\|\| jsonb_build_object\('claims', coalesce\(\(evidence->'research'->>'claims'\)::int, 0\) \+ 1\)\)/);
    // Bounded: a draft whose passes keep dying is not taken over for ever.
    expect(t).toMatch(/and coalesce\(\(evidence->'research'->>'claims'\)::int, 0\) < \?\s+and \(/);
    expect(t).toMatch(/id::text = any\(\?::text\[\]\) and status = 'draft' and evidence is not null and created_at > now\(\) - interval '12 hours'/);
    // Free: never claimed (an older one-time mark counts once it is a lease old and left no Stage C evidence) ...
    expect(t).toMatch(/evidence->'research' is null and \(evidence->'enrich' is null or \(evidence->'shadow' is null and \(evidence->'enrich'->>'claimedAt'\)::timestamptz <= \?::timestamptz\)\)/);
    // ... waiting with attempts left and due ...
    expect(t).toMatch(/'pending', 'partially_completed', 'deferred_budget', 'deferred_time', 'retryable_failure'\) and coalesce\(\(evidence->'research'->>'attempts'\)::int, 0\) < \?/);
    // ... or held by an expired lease.
    expect(t).toMatch(/\('claimed', 'processing'\) and \(evidence->'research'->>'claimExpiresAt'\)::timestamptz <= \?::timestamptz/);
    const lease = JSON.parse(calls[0].values[1] as string);
    expect(lease).toEqual({ state: 'claimed', claimId: 'c1', runId: 'c1', claimedAt: at, claimExpiresAt: '2026-12-14T17:10:00.000Z', updatedAt: at });
    expect(calls[0].values).toEqual([expect.any(String), expect.any(String), CHAIN, ['d1', 'd2'], 5, '2026-12-14T16:50:00.000Z', 3, at, at]);
    expect(await claimResearch(CHAIN, [], { claimId: 'c', passId: 'c', scanRunId: 'r', at })).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it('saveResearch: writes only while this claim holds the draft and it is still a draft', async () => {
    results = [[{ id: 'd' }]];
    const research = { state: 'processing' } as never;
    expect(await saveResearch(CHAIN, 'd', 'c1', research)).toBe(true);
    expect(calls[0].text).toMatch(/update x_intents set evidence = evidence \|\| \?::jsonb where chain_id = \? and id = \? and status = 'draft' and evidence is not null and evidence->'research'->>'claimId' = \? returning id/);
    expect(calls[0].values).toEqual([JSON.stringify({ research }), CHAIN, 'd', 'c1']);
    results = [[]];
    const shadow = { version: 'x-intents-shadow-1' } as never;
    expect(await saveResearch(CHAIN, 'd', 'stale', research, shadow)).toBe(false);
    expect(calls[1].values[0]).toBe(JSON.stringify({ research, shadow }));
  });
});

describe('expireOldDrafts', () => {
  it('expires drafts older than 12 hours on the chain and returns the count', async () => {
    results = [[{ id: 'a' }, { id: 'b' }]];
    expect(await expireOldDrafts(CHAIN)).toBe(2);
    expect(calls[0].text).toMatch(/set status = 'expired' where chain_id = \? and status = 'draft' and created_at <= now\(\) - interval '12 hours'/);
    expect(calls[0].values).toEqual([CHAIN]);
  });
});

describe('activity (plan 1.5)', () => {
  it('records an observation: heat, flags, state, observed and verified now, peak_heat only up, trimmed history', async () => {
    results = [[{ id: 'a' }]];
    const at = '2026-12-05T10:00:00.000Z';
    const history = Array.from({ length: 25 }, (_, n) => ({ at, heat: n }));
    expect(await recordObservation(CHAIN, 'a', { heat: 40, flags: ['coordinated'], state: 'cooling', at, history })).toBe(true);
    expect(calls[0].text).toMatch(/set heat = \?, heat_flags = \?::jsonb, peak_heat = greatest\(peak_heat, \?\), activity_state = \?, last_observed_at = \?, last_verified_at = \?/);
    expect(calls[0].values.slice(0, 6)).toEqual([40, JSON.stringify(['coordinated']), 40, 'cooling', at, at]);
    expect(JSON.parse(calls[0].values[6] as string)).toHaveLength(20);
    expect(calls[0].values.slice(-2)).toEqual([CHAIN, 'a']);
  });

  it('sets the activity state without touching heat, and keeps the last failure time unless a new one is given', async () => {
    await recordActivityState(CHAIN, 'a', 'awaiting_update', null);
    expect(calls[0].text).not.toMatch(/heat/);
    expect(calls[0].text).toMatch(/last_verify_failed_at = coalesce\(\?::timestamptz, last_verify_failed_at\)/);
    expect(calls[0].values).toEqual(['awaiting_update', null, null, CHAIN, 'a']);
  });

  it('records a completed recheck as verified (its time), so the 24-hour cooldown applies', async () => {
    await recordActivityState(CHAIN, 'a', 'awaiting_update', null, '2026-12-08T12:00:00.000Z');
    expect(calls[0].text).toMatch(/last_verified_at = coalesce\(\?::timestamptz, last_verified_at\)/);
    expect(calls[0].values).toEqual(['awaiting_update', null, '2026-12-08T12:00:00.000Z', CHAIN, 'a']);
  });

  it('reports migration 016 as applied only when all five columns exist', async () => {
    results = [[{ n: 5 }], [{ n: 3 }]];
    expect(await xIntentsSchemaReady()).toBe(true);
    expect(await xIntentsSchemaReady()).toBe(false);
  });
});

describe('leanOf', () => {
  it('reads a stored state as given', () => {
    expect(leanOf({ x_lean: 0.62, x_lean_state: 'insufficient' })).toEqual({ xLean: 0.62, xLeanState: 'insufficient' });
    expect(leanOf({ x_lean: null, x_lean_state: 'unknown' })).toEqual({ xLean: null, xLeanState: 'unknown' });
  });

  it('reads an older row\'s 0.5 (the old fallback for no lean) as unknown, and any other number as available', () => {
    expect(leanOf({ x_lean: '0.5' })).toEqual({ xLean: null, xLeanState: 'unknown' });
    expect(leanOf({ x_lean: 0.7 })).toEqual({ xLean: 0.7, xLeanState: 'available' });
    expect(leanOf({ x_lean: null })).toEqual({ xLean: null, xLeanState: 'unknown' });
  });
});

describe('liveIntentQuestions', () => {
  it('returns lowercase questions of draft, approved and published rows on the chain', async () => {
    results = [[{ q: 'will a happen?' }, { q: 'will b happen?' }]];
    expect(await liveIntentQuestions(CHAIN)).toEqual(['will a happen?', 'will b happen?']);
    expect(calls[0].text).toMatch(/select lower\(question\) as q from x_intents where chain_id = \? and status in \('draft', 'approved', 'published'\)/);
    expect(calls[0].values).toEqual([CHAIN]);
  });
});

describe('intentsForEquivalence', () => {
  it('reads live rows and rows decided (or created) within the window, newest first and bounded, read-only', async () => {
    results = [[]];
    expect(await intentsForEquivalence(CHAIN, 30)).toEqual([]);
    expect(calls[0].text).toMatch(/^select \* from x_intents where chain_id = \? and \(status in \('draft', 'approved', 'published'\) or coalesce\(decided_at, created_at\) > now\(\) - \?::int \* interval '1 day'\)/);
    expect(calls[0].text).toMatch(/order by created_at desc limit 500$/);
    expect(calls[0].values).toEqual([CHAIN, 30]);
  });
});

describe('livePriceIntents', () => {
  it('reads draft, approved and published price rows on the chain, bounded', async () => {
    results = [[]];
    expect(await livePriceIntents(CHAIN)).toEqual([]);
    expect(calls[0].text).toMatch(/^select \* from x_intents where chain_id = \? and kind = 'price' and status in \('draft', 'approved', 'published'\) order by created_at desc limit 1000$/);
    expect(calls[0].values).toEqual([CHAIN]);
  });
});

describe('every call is chain scoped', () => {
  it('has chain_id in each statement', async () => {
    await insertIntentDrafts(CHAIN, [draft()]);
    await listIntents(CHAIN, { limit: 5 });
    await listIntents(CHAIN, { status: 'approved', limit: 5 });
    await decideIntent(CHAIN, 'a', 'approved');
    await approvedIntentsToPublish(CHAIN, 3);
    await markIntentsPublished(CHAIN, [{ intentId: 'a', marketId: 'm' }]);
    await markIntentsFailed(CHAIN, ['a'], 'e');
    await markIntentsFailedEach(CHAIN, [{ intentId: 'a', error: 'e' }]);
    await ladderMembers(CHAIN, ['L']);
    await expireOldDrafts(CHAIN);
    await recordObservation(CHAIN, 'a', { heat: 1, flags: [], state: 'active', at: '2026-12-05T10:00:00.000Z', history: [] });
    await recordActivityState(CHAIN, 'a', 'stale', null);
    await liveIntentQuestions(CHAIN);
    expect(calls).toHaveLength(13);
    for (const c of calls) {
      expect(c.text).toMatch(/chain_id/);
      expect(c.values).toContain(CHAIN);
    }
  });
});

const statements = (file: string) =>
  readFileSync(join(process.cwd(), 'db', 'migrations', file), 'utf8')
    .split('-- statement').map((s) => s.replace(/^\s*--.*$/gm, '').trim()).filter(Boolean);
const flat = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

describe('migration 014: x_intents', () => {
  const sql = statements('014_x_intents.sql').map(flat);
  const table = sql.find((s) => s.startsWith('create table if not exists x_intents')) ?? '';

  it('creates the table with a column for every XIntent field', () => {
    for (const part of [
      'id text primary key', 'chain_id bigint not null',
      "status text not null default 'draft' check (status in ('draft', 'approved', 'rejected', 'published', 'failed', 'expired'))",
      "grp text not null check (grp in ('markets', 'world', 'trending'))",
      "kind text not null check (kind in ('price', 'event', 'word_watch'))",
      "category text not null check (category in ('crypto', 'sports', 'politics', 'technology', 'economics', 'culture'))",
      'ladder_id text', 'ladder_step integer', 'topic text not null', 'question text not null', 'rule text not null',
      'if_unclear text not null', 'deadline text not null', 'deadline_time timestamptz', 'source_name text not null',
      'source_url text not null', 'symbol text', 'threshold double precision', 'watch_word text', 'heat double precision not null',
      "heat_flags jsonb not null default '[]'::jsonb", 'peak_heat double precision not null', 'x_lean double precision not null',
      'approx_posts bigint not null', 'venue jsonb', 'counter_case text', "citations jsonb not null default '[]'::jsonb",
      'model text not null', 'created_at timestamptz not null default now()', 'decided_at timestamptz',
      'published_market_id text', 'error text',
    ]) expect(table).toContain(part);
  });

  it('indexes the review queue and ladders, and blocks a live duplicate question per chain', () => {
    expect(sql).toContain('create index if not exists x_intents_queue_idx on x_intents (chain_id, status, created_at desc)');
    expect(sql).toContain('create index if not exists x_intents_ladder_idx on x_intents (chain_id, ladder_id)');
    expect(sql).toContain("create unique index if not exists x_intents_live_question_uniq on x_intents (chain_id, lower(question)) where status in ('draft', 'approved', 'published')");
  });

  it('is additive only', () => {
    for (const s of sql) expect(s).not.toMatch(/\b(drop|delete|update|truncate|alter)\b/);
  });
});

describe('migration 016: x_intents evidence and activity', () => {
  const sql = statements('016_x_intents_evidence.sql').map(flat);

  it('adds every column the store writes, idempotently', () => {
    for (const col of ['x_lean_state text', 'evidence jsonb', "counter_citations jsonb not null default '[]'::jsonb", 'activity_state text',
      'last_observed_at timestamptz', 'last_verified_at timestamptz', 'last_verify_failed_at timestamptz',
      "heat_history jsonb not null default '[]'::jsonb"]) {
      expect(sql.some((s) => s.startsWith(`alter table x_intents add column if not exists ${col}`))).toBe(true);
    }
    expect(sql).toContain('alter table x_intents alter column x_lean drop not null');
  });

  it('only adds columns and relaxes one NOT NULL: no data is dropped, deleted or rewritten', () => {
    for (const s of sql) {
      expect(s).not.toMatch(/\b(delete|update|truncate|drop table|drop column|rename)\b/);
      if (/\bdrop\b/.test(s)) expect(s).toBe('alter table x_intents alter column x_lean drop not null');
    }
  });

  it('checks the two state columns against the values the app writes', () => {
    expect(sql.join(' ')).toContain("check (x_lean_state in ('available', 'insufficient', 'unknown', 'unavailable', 'stale'))");
    expect(sql.join(' ')).toContain("check (activity_state in ('active', 'cooling', 'awaiting_update', 'stale', 'unknown'))");
  });
});

describe('job runs (T5)', () => {
  it('starts a run only when none started within the interval, under a per-chain lock, at 0 calls (each attempt takes its own slot)', async () => {
    results = [[], [{ id: 'r1' }]];
    const id = await startRun(CHAIN, 4);
    expect(id).toEqual(expect.any(String));
    // Two statements in one transaction: the lock first, so the insert's not-exists check sees any run that won it.
    expect(transactions).toEqual([2]);
    expect(calls[0].text).toMatch(/^select pg_advisory_xact_lock\(hashtext\(\?\)\)/);
    expect(calls[0].values).toEqual([`x-intents:${CHAIN}`]);
    expect(calls[1].text).toMatch(/^insert into x_intents_runs/);
    expect(calls[1].text).toMatch(/where not exists \(select 1 from x_intents_runs where chain_id = \? and id not like 'day:%'\s+and started_at > now\(\) - make_interval\(secs => \?\)\)/);
    expect(calls[1].values).toEqual([expect.any(String), CHAIN, CHAIN, 14400]);
    results = [[], []];
    expect(await startRun(CHAIN, 4)).toBeNull();
  });

  it('finishes a run with counts, rejections and trimmed errors, leaving the call count to the slots', async () => {
    await finishRun(CHAIN, 'r1', { grokCalls: 7, drafted: 5, rejected: [{ question: 'q', reasons: ['x'] }], errors: ['e'.repeat(400)] });
    const c = calls[0];
    expect(c.text).toMatch(/^update x_intents_runs set finished_at = now\(\)/);
    // An overlapping pass may still be taking slots on this row: an absolute count here would overwrite them.
    expect(c.text).not.toMatch(/grok_calls/);
    expect(c.values).toEqual([5, JSON.stringify([{ question: 'q', reasons: ['x'] }]), JSON.stringify(['e'.repeat(300)]), CHAIN, 'r1']);
  });

  it('reads the last start time and the calls made today', async () => {
    results = [[{ started_at: new Date('2026-12-05T08:00:00Z') }], [{ calls: '12' }]];
    expect(await lastRunStartedAt(CHAIN)).toBe('2026-12-05T08:00:00.000Z');
    expect(await grokCallsToday(CHAIN)).toBe(12);
    expect(calls[1].text).toMatch(/date_trunc\('day'/);
    results = [[{ started_at: null }], []];
    expect(await lastRunStartedAt(CHAIN)).toBeNull();
    expect(await grokCallsToday(CHAIN)).toBe(0);
  });

  it('lists approved and published intents for re-scoring', async () => {
    results = [[{ id: 'a', grp: 'world', topic: 't', question: 'q?', heat: '40', peak_heat: '55', heat_flags: null, last_observed_at: null, created_at: '2026-12-05T10:00:00Z', heat_history: null,
      status: 'published', last_verified_at: '2026-12-06T10:00:00Z', last_verify_failed_at: null,
      kind: 'event', deadline: '2026-12-20', deadline_time: null, market_state: 'CLOSED' }]];
    expect(await liveIntentsForRescore(CHAIN)).toEqual([{
      id: 'a', group: 'world', topic: 't', question: 'q?', heat: 40, peakHeat: 55, heatFlags: [],
      // An older row never observed falls back to when it was created.
      lastObservedAt: '2026-12-05T10:00:00.000Z', heatHistory: [],
      // For the targeted recheck: published first, and nothing tried again within 24 hours.
      status: 'published', lastVerifiedAt: '2026-12-06T10:00:00.000Z', lastVerifyFailedAt: null,
      // Pre-live audit 1.6: the close and the indexed market state, so no paid recheck goes to a closed market.
      closesAt: '2026-12-20T23:59:59.000Z', marketState: 'CLOSED',
    }]);
    expect(calls[0].text).toMatch(/status in \('approved', 'published'\)/);
    expect(calls[0].text).toMatch(/left join markets_v2 m on m\.chain_id = x\.chain_id and lower\(m\.market_id\) = lower\(x\.published_market_id\)/);
  });

  it('scopes every run statement to the chain', async () => {
    await startRun(CHAIN, 4);
    await finishRun(CHAIN, 'r', { grokCalls: 0, drafted: 0, rejected: [], errors: [] });
    await lastRunStartedAt(CHAIN);
    await grokCallsToday(CHAIN);
    await liveIntentsForRescore(CHAIN);
    for (const c of calls) {
      // The run lock is keyed by chain id; every other statement filters on chain_id.
      if (c.text.startsWith('select pg_advisory_xact_lock')) { expect(c.values).toEqual([`x-intents:${CHAIN}`]); continue; }
      expect(c.text).toMatch(/chain_id/);
      expect(c.values).toContain(CHAIN);
    }
  });
});

describe('migration 014: x_intents_runs', () => {
  const sql = statements('014_x_intents.sql').map(flat);
  const table = sql.find((s) => s.startsWith('create table if not exists x_intents_runs')) ?? '';

  it('creates the run log table and its index', () => {
    for (const part of ['id text primary key', 'chain_id bigint not null', 'started_at timestamptz not null default now()',
      'finished_at timestamptz', 'grok_calls integer not null default 0', 'drafted integer not null default 0',
      "rejected jsonb not null default '[]'::jsonb", "errors jsonb not null default '[]'::jsonb"]) expect(table).toContain(part);
    expect(sql).toContain('create index if not exists x_intents_runs_chain_started_idx on x_intents_runs (chain_id, started_at desc)');
  });
});

describe('counter-case backfill (T5)', () => {
  it('lists fresh drafts without a counter-case, coordinated last, hottest first', async () => {
    results = [[row({ counter_case: null })]];
    const list = await draftsMissingCounterCase(CHAIN, 5);
    expect(list).toHaveLength(1);
    const c = calls[0];
    expect(c.text).toMatch(/status = 'draft' and counter_case is null and created_at > now\(\) - interval '12 hours'/);
    expect(c.text).toContain(`order by (heat_flags @> '["coordinated"]'::jsonb) asc, heat desc`);
    expect(c.values).toEqual([CHAIN, 5]);
    calls.length = 0;
    expect(await draftsMissingCounterCase(CHAIN, 0)).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('sets a counter-case only on a draft that has none, chain scoped', async () => {
    results = [[{ id: 'a' }], []];
    const cites = [{ url: 'https://www.bls.gov/x', title: null, kind: 'web' as const }];
    expect(await setCounterCase(CHAIN, 'a', 'text', cites)).toBe(true);
    expect(await setCounterCase(CHAIN, 'a', 'text', cites)).toBe(false);
    expect(calls[0].text).toMatch(/where chain_id = \? and id = \? and status = 'draft' and counter_case is null/);
    expect(calls[0].values).toEqual(['text', JSON.stringify(cites), CHAIN, 'a']);
  });
});

describe('getIntent', () => {
  it('reads one intent scoped to the chain, or null', async () => {
    results = [[row({ id: 'i9' })]];
    expect((await getIntent(CHAIN, 'i9'))?.id).toBe('i9');
    expect(calls[0].text).toMatch(/where chain_id = \? and id = \?/);
    expect(calls[0].values).toEqual([CHAIN, 'i9']);
    expect(await getIntent(CHAIN, 'missing')).toBeNull();
  });
});

describe('ladderSteps', () => {
  it('reads every step of one ladder on this chain, in step order, with evidence', async () => {
    results = [[row({ id: 'a', ladder_id: 'lad', ladder_step: 1 }), row({ id: 'b', ladder_id: 'lad', ladder_step: 2 })]];
    expect((await ladderSteps(CHAIN, 'lad')).map((i) => i.id)).toEqual(['a', 'b']);
    expect(calls[0].text).toMatch(/where chain_id = \? and ladder_id = \? order by ladder_step/);
    expect(calls[0].values).toEqual([CHAIN, 'lad']);
  });
});

describe('day rows: calls made after UTC midnight for an earlier scan (independent audit follow-up)', () => {
  it('openDayRow inserts the counting row for the day once, starting at 00:00 UTC, already finished', async () => {
    results = [[]];
    expect(await openDayRow(CHAIN, '2026-12-05')).toBe(true);
    expect(calls[0].text).toMatch(/insert into x_intents_runs \(id, chain_id, started_at, finished_at, grok_calls\)\s+values \(\?, \?, \?, \?, 0\) on conflict \(id\) do nothing/);
    expect(calls[0].values).toEqual([`day:${CHAIN}:2026-12-05`, CHAIN, '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z']);
    expect(dayRowId(CHAIN, '2026-12-05')).toBe(`day:${CHAIN}:2026-12-05`);
    expect(await openDayRow(CHAIN, "2026-12-05'; drop")).toBe(false);
  });

  it('day rows are never a scan: the interval guard, the newest run, the last start and recent runs leave them out', async () => {
    results = [[{ id: 'r' }]];
    await startRun(CHAIN, 4);
    expect(calls.at(-1)!.text).toMatch(/where chain_id = \? and id not like 'day:%'\s+and started_at > now\(\)/);
    results = [[{ started_at: null }]];
    await lastRunStartedAt(CHAIN);
    expect(calls.at(-1)!.text).toMatch(/max\(started_at\) as started_at from x_intents_runs where chain_id = \? and id not like 'day:%'/);
    results = [[{ id: 'r2', started_at: '2026-12-05T10:00:00.000Z', finished_at: '2026-12-05T10:04:00.000Z' }]];
    expect(await recentRuns(CHAIN, '2026-12-05T00:00:00.000Z')).toEqual([{ id: 'r2', startedAt: '2026-12-05T10:00:00.000Z', finishedAt: '2026-12-05T10:04:00.000Z' }]);
    expect(calls.at(-1)!.text).toMatch(/id not like 'day:%' and started_at >= \? order by started_at desc limit 12/);
  });

  it('the daily call count still includes day rows (they start at 00:00 UTC today)', async () => {
    results = [[{ calls: 4 }]];
    expect(await grokCallsToday(CHAIN)).toBe(4);
    expect(calls.at(-1)!.text).not.toMatch(/day:/);
  });
});
