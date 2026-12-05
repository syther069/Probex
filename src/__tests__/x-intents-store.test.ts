import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NewIntentDraft } from '@/lib/x-intents-types';

// Every tagged-template call is recorded; each call takes the next queued result (or [] when the queue is empty).
const calls: { text: string; values: unknown[] }[] = [];
let results: Record<string, unknown>[][] = [];
vi.mock('@/lib/db', () => ({
  getSql: () => (strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ text: strings.join('?').replace(/\s+/g, ' ').trim(), values });
    return Promise.resolve(results.shift() ?? []);
  },
}));

import {
  approvedIntentsToPublish, decideIntent, expireOldDrafts, insertIntentDrafts, listIntents, liveIntentQuestions,
  markIntentFailed, markIntentPublished, updateHeat,
} from '@/lib/x-intents-store';

const CHAIN = 5042002;

beforeEach(() => { calls.length = 0; results = []; });

const draft = (over: Partial<NewIntentDraft> = {}): NewIntentDraft => ({
  chainId: CHAIN, group: 'world', kind: 'event', category: 'POLITICS', ladderId: null, ladderStep: null,
  topic: 'Shutdown talks', question: 'Will OPM report federal offices closed on 2026-12-12?',
  rule: 'YES if the OPM operating status page shows closed for 2026-12-12.', ifUnclear: 'NO',
  deadline: '2026-12-12', deadlineTime: null, sourceName: 'OPM', sourceUrl: 'https://www.opm.gov/policy-data-oversight/snow-dismissal-procedures/current-status/',
  symbol: null, threshold: null, watchWord: null, heat: 62.5, heatFlags: ['spike'], xLean: 0.4, approxPosts: 1200,
  venue: null, counterCase: null, citations: [{ url: 'https://x.com/a/status/1', title: null, kind: 'x' }], model: 'grok-4',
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
      venue: { venue: 'kalshi', url: 'https://kalshi.com/x', title: 't', yesPrice: 0.4 }, counterCase: 'c', citations: [],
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
    expect(text.match(/chain_id = \?/g)).toHaveLength(2);
    expect(values.filter((v) => v === CHAIN)).toHaveLength(2);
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

  it('marks an approved row published with its market id', async () => {
    results = [[{ id: 'a' }]];
    expect(await markIntentPublished(CHAIN, 'a', '0xabc')).toBe(true);
    expect(calls[0].text).toMatch(/set status = 'published', published_market_id = \?, error = null where chain_id = \? and id = \? and status = 'approved'/);
    expect(calls[0].values).toEqual(['0xabc', CHAIN, 'a']);
    expect(await markIntentPublished(CHAIN, 'a', '0xabc')).toBe(false);
  });

  it('marks an approved row failed with a trimmed error', async () => {
    await markIntentFailed(CHAIN, 'a', 'x'.repeat(1000));
    expect(calls[0].text).toMatch(/set status = 'failed', error = \? where chain_id = \? and id = \? and status = 'approved'/);
    expect((calls[0].values[0] as string).length).toBe(300);
    expect(calls[0].values.slice(1)).toEqual([CHAIN, 'a']);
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

describe('updateHeat', () => {
  it('sets heat and flags and only ever raises peak_heat', async () => {
    results = [[{ id: 'a' }]];
    expect(await updateHeat(CHAIN, 'a', 40, ['coordinated', 'new_accounts'])).toBe(true);
    expect(calls[0].text).toMatch(/set heat = \?, heat_flags = \?::jsonb, peak_heat = greatest\(peak_heat, \?\) where chain_id = \? and id = \?/);
    expect(calls[0].values).toEqual([40, JSON.stringify(['coordinated', 'new_accounts']), 40, CHAIN, 'a']);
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

describe('every call is chain scoped', () => {
  it('has chain_id in each statement', async () => {
    await insertIntentDrafts(CHAIN, [draft()]);
    await listIntents(CHAIN, { limit: 5 });
    await listIntents(CHAIN, { status: 'approved', limit: 5 });
    await decideIntent(CHAIN, 'a', 'approved');
    await approvedIntentsToPublish(CHAIN, 3);
    await markIntentPublished(CHAIN, 'a', 'm');
    await markIntentFailed(CHAIN, 'a', 'e');
    await expireOldDrafts(CHAIN);
    await updateHeat(CHAIN, 'a', 1, []);
    await liveIntentQuestions(CHAIN);
    expect(calls).toHaveLength(10);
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
      'approx_posts integer not null', 'venue jsonb', 'counter_case text', "citations jsonb not null default '[]'::jsonb",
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
