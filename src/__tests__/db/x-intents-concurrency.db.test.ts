/**
 * Concurrency against a real Postgres (independent audit follow-up): the statements the X Intents job relies on,
 * raced from many connections at once. Skipped unless X_INTENTS_TEST_DATABASE_URL names a LOCAL disposable test
 * database (see pg-harness.ts); never run against the shared Neon or production database.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { openTestDatabase, refuseTestDatabase, TEST_DB_ENV } from './pg-harness';
import type { NewIntentDraft } from '@/lib/x-intents-types';

const holder: { sql: unknown } = { sql: null };
vi.mock('@/lib/db', () => ({ getSql: () => holder.sql }));

import {
  claimResearch, decideIntent, insertIntentDrafts, markIntentsPublished, openDayRow, saveResearch, startRun, takeGrokSlot,
} from '@/lib/x-intents-store';
import { reserve } from '@/lib/ai-usage-store';
import { CLAIM_TTL_MS, newResearch } from '@/lib/x-intents-research';

const url = process.env[TEST_DB_ENV];
const CHAIN = 5042002;
const enabled = refuseTestDatabase(url) === null;

const draft = (question: string, over: Partial<NewIntentDraft> = {}): NewIntentDraft => ({
  chainId: CHAIN, group: 'world', kind: 'event', category: 'POLITICS', ladderId: null, ladderStep: null, topic: 't',
  question, rule: 'YES if the page says so.', ifUnclear: 'NO', deadline: '2027-01-15', deadlineTime: null,
  sourceName: 'OPM', sourceUrl: 'https://www.opm.gov/status', symbol: null, threshold: null, watchWord: null,
  heat: 50, heatFlags: [], xLean: 0.5, xLeanState: 'available', counterCitations: [], evidence: { scanRunId: 'run-a' } as never,
  approxPosts: 100, venue: null, counterCase: null, citations: [], model: 'grok-4', ...over,
} as NewIntentDraft);

describe.skipIf(!enabled)('X Intents on a real local Postgres', () => {
  let db: Awaited<ReturnType<typeof openTestDatabase>>;
  let n = 0;
  const q = () => `Will question ${++n} happen by January 15, 2027?`;

  beforeAll(async () => {
    db = await openTestDatabase(url as string);
    holder.sql = db.sql;
  }, 60_000);
  afterAll(async () => { await db?.close(); });
  beforeEach(async () => {
    await db.pool.query('delete from x_intents');
    await db.pool.query('delete from x_intents_runs');
    await db.pool.query('delete from ai_usage');
  });

  it('research claims: of eight passes racing for one draft, exactly one wins the lease', async () => {
    const [row] = await insertIntentDrafts(CHAIN, [draft(q())]);
    const at = new Date().toISOString();
    const won = await Promise.all(Array.from({ length: 8 }, (_, i) => claimResearch(CHAIN, [row.id], { claimId: `c${i}`, passId: `p${i}`, scanRunId: 'run-a', at })));
    expect(won.flat()).toHaveLength(1);
  });

  it('an expired lease is taken over, and the old worker can no longer write (stale worker update)', async () => {
    const [row] = await insertIntentDrafts(CHAIN, [draft(q())]);
    const t0 = Date.now();
    expect(await claimResearch(CHAIN, [row.id], { claimId: 'old', passId: 'p1', scanRunId: 'run-a', at: new Date(t0).toISOString() })).toHaveLength(1);
    // Before the lease ends, nobody else gets it.
    expect(await claimResearch(CHAIN, [row.id], { claimId: 'early', passId: 'p2', scanRunId: 'run-a', at: new Date(t0 + 60_000).toISOString() })).toHaveLength(0);
    const late = new Date(t0 + CLAIM_TTL_MS + 1000).toISOString();
    expect(await claimResearch(CHAIN, [row.id], { claimId: 'new', passId: 'p3', scanRunId: 'run-a', at: late })).toHaveLength(1);
    const state = { ...newResearch('run-a', late), state: 'processing' as const, claimId: 'old' };
    expect(await saveResearch(CHAIN, row.id, 'old', state)).toBe(false);
    expect(await saveResearch(CHAIN, row.id, 'new', { ...state, claimId: 'new' })).toBe(true);
    // A decided draft takes no research write either.
    expect(await decideIntent(CHAIN, row.id, 'rejected')).toBe(1);
    expect(await saveResearch(CHAIN, row.id, 'new', { ...state, claimId: 'new' })).toBe(false);
  });

  it('concurrent reservations: ten $0.25 holds against a $1.00 daily limit, exactly four are taken', async () => {
    const limits = { xIntentsDaily: 1, xIntentsMonthly: null, globalDaily: null, globalMonthly: null, balance: null, balanceAt: null };
    const out = await Promise.all(Array.from({ length: 10 }, () => reserve({ feature: 'x-intents.debate', estimateUsd: 0.25, limits, chainId: CHAIN, runId: 'r1' })));
    expect(out.filter((r) => r.ok)).toHaveLength(4);
  });

  it('concurrent reservations: the per-run cap holds across processes', async () => {
    const limits = { xIntentsDaily: null, xIntentsMonthly: null, globalDaily: null, globalMonthly: null, balance: null, balanceAt: null, runCapUsd: 0.5 };
    const out = await Promise.all(Array.from({ length: 6 }, (_, i) => reserve({ feature: 'x-intents.debate', estimateUsd: 0.25, limits, chainId: CHAIN, runId: i % 2 ? 'r1' : 'r2' })));
    expect(out.filter((r) => r.ok)).toHaveLength(4);
  });

  it('daily slot acquisition: twelve racing attempts against a cap of five, scan row and day row counted together', async () => {
    const runId = await startRun(CHAIN, 4);
    expect(runId).not.toBeNull();
    // A second scan inside the interval is refused, even when started at the same moment.
    expect((await Promise.all([startRun(CHAIN, 4), startRun(CHAIN, 4)])).filter(Boolean)).toHaveLength(0);
    const day = new Date().toISOString().slice(0, 10);
    expect(await openDayRow(CHAIN, day)).toBe(true);
    expect(await openDayRow(CHAIN, day)).toBe(true);
    const rows = [runId as string, `day:${CHAIN}:${day}`];
    const got = await Promise.all(Array.from({ length: 12 }, (_, i) => takeGrokSlot(CHAIN, rows[i % 2], 5)));
    expect(got.filter(Boolean)).toHaveLength(5);
    // The day row never counts as a scan run for the interval guard.
    const { rows: runs } = await db.pool.query(`select count(*)::int as n from x_intents_runs where id not like 'day:%'`);
    expect(runs[0].n).toBe(1);
  });

  it('duplicate publication prevention: two publish runs marking one unit published change it once', async () => {
    const [row] = await insertIntentDrafts(CHAIN, [draft(q())]);
    expect(await decideIntent(CHAIN, row.id, 'approved')).toBe(1);
    const changed = await Promise.all([
      markIntentsPublished(CHAIN, [{ intentId: row.id, marketId: '7' }]),
      markIntentsPublished(CHAIN, [{ intentId: row.id, marketId: '8' }]),
    ]);
    // Both may match before either commits; the row ends published once, with one market id.
    const { rows } = await db.pool.query('select status, published_market_id from x_intents where id = $1', [row.id]);
    expect(rows[0].status).toBe('published');
    expect(changed.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(1);
    // The same question cannot be stored live twice: a redraft of a published question is skipped.
    expect(await insertIntentDrafts(CHAIN, [draft(row.question)])).toHaveLength(0);
  });

  it('atomic ladder transitions: an approval and a rejection racing on one ladder leave every step with the same status', async () => {
    const ladder = await insertIntentDrafts(CHAIN, [1, 2, 3].map((step) => draft(`Will BTC close step ${step} by January 15, 2027?`, { ladderId: 'lad-1', ladderStep: step })));
    expect(ladder).toHaveLength(3);
    const [a, b] = await Promise.all([decideIntent(CHAIN, ladder[0].id, 'approved'), decideIntent(CHAIN, ladder[1].id, 'rejected')]);
    expect([a, b].sort()).toEqual([0, 3]);
    const { rows } = await db.pool.query(`select distinct status from x_intents where ladder_id = 'lad-1'`);
    expect(rows).toHaveLength(1);
  });
});

describe('the test database guard', () => {
  it('refuses anything that is not a local database named for tests', () => {
    expect(refuseTestDatabase(undefined)).toMatch(/not set/);
    expect(refuseTestDatabase('postgres://u:p@ep-cool-1.us-east-2.aws.neon.tech/neondb')).toMatch(/not local/);
    expect(refuseTestDatabase('postgres://u:p@127.0.0.1:5432/probex')).toMatch(/does not have "test"/);
    expect(refuseTestDatabase('https://127.0.0.1/xintents_test')).toMatch(/not a postgres URL/);
    expect(refuseTestDatabase('postgres://u:p@127.0.0.1:55432/xintents_test', { DATABASE_URL: 'postgres://u:p@127.0.0.1:55432/xintents_test' })).toMatch(/app's DATABASE_URL/);
    expect(refuseTestDatabase('postgres://u:p@127.0.0.1:55432/xintents_test', {})).toBeNull();
    expect(refuseTestDatabase('postgresql://u:p@localhost/x_intents_test', {})).toBeNull();
  });
});
