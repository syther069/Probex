import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ calls: [] as { network?: string; text: string; values: unknown[] }[], rows: [] as unknown[] }));
vi.mock('@/lib/db', () => ({
  getSql: (network?: string) => (strings: TemplateStringsArray, ...values: unknown[]) => {
    db.calls.push({ network, text: strings.join('?').replace(/\s+/g, ' '), values });
    return Promise.resolve(db.rows);
  },
}));

import { sqlActionStore } from '@/lib/admin/action-store';
import { closeToVoid, listSettlementQueue, settlementStage, settlesByHand, STAGE_ORDER, STAGE_TITLE } from '@/lib/admin/settlement-queue';
import { decideCandidate } from '@/lib/markets/promotion-queue';
import { getNetwork } from '@/lib/networks';

const DAY = 86_400;
const NOW = 1_800_000_000;
const market = (over: object = {}) => ({ state: 'OPEN', oracleState: 'NONE', closeTime: NOW + DAY, voidAfter: NOW + 10 * DAY, ...over });

beforeEach(() => { db.calls = []; db.rows = []; });

describe('settlement stages', () => {
  it.each([
    ['open', {}],
    ['request', { closeTime: NOW }],
    ['request', { state: 'CLOSED' }],
    ['awaiting', { state: 'CLOSED', oracleState: 'REQUESTED' }],
    ['proposed', { state: 'CLOSED', oracleState: 'PROPOSED' }],
    ['disputed', { state: 'CLOSED', oracleState: 'DISPUTED' }],
    ['settled', { state: 'CLOSED', oracleState: 'SETTLED' }],
    ['void', { state: 'CLOSED', oracleState: 'REQUESTED', voidAfter: NOW }],
    ['proposed', { state: 'CLOSED', oracleState: 'PROPOSED', voidAfter: NOW }],
  ])('is %s for %o', (stage, over) => {
    expect(settlementStage(market(over), NOW)).toBe(stage);
  });

  it('every stage has a title and a place in the list', () => {
    expect([...STAGE_ORDER].sort()).toEqual(Object.keys(STAGE_TITLE).sort());
  });

  it('warns in the last three days before the void time', () => {
    expect(closeToVoid(market({ voidAfter: NOW + 3 * DAY }), NOW)).toBe(false);
    expect(closeToVoid(market({ voidAfter: NOW + 3 * DAY - 1 }), NOW)).toBe(true);
    expect(closeToVoid(market({ voidAfter: NOW }), NOW)).toBe(false);
  });

  it('only event and word-watch markets are settled by hand', () => {
    expect(['event', 'word_watch', 'price', null].map((kind) => settlesByHand({ kind }))).toEqual([true, true, false, false]);
  });

  it('reads V2.1 markets of one chain, told apart by their trading cutoff (V2 has the same protocol version)', async () => {
    await listSettlementQueue('testnet', NOW);
    const [call] = db.calls;
    expect(call.network).toBe('testnet');
    expect(call.values.filter((v) => v === getNetwork('testnet').chainId)).toHaveLength(3);
    expect(call.text).toContain("(to_jsonb(m.*) ->> 'trading_cutoff') is not null");
    expect(call.text).not.toContain('protocol_version');
  });
});

describe('action queue SQL', () => {
  const store = () => sqlActionStore('testnet');
  it('every statement stays on its chain, and claim and cancel only move a waiting row', async () => {
    const s = store();
    await s.insert({ id: 'i', kind: 'k', payload: {}, payloadHash: 'h', target: 't', actor: 'a', waitSeconds: 600 });
    await s.claim('i'); await s.cancel('i'); await s.due(5); await s.setTx('i', '0x'); await s.finish('i', 'done', 'm'); await s.markStale(15); await s.recent(5);
    for (const call of db.calls) expect(call.values).toContain(getNetwork('testnet').chainId);
    const [insert, claim, cancel, , , finish, stale] = db.calls.map((c) => c.text);
    expect(insert).toContain("on conflict (chain_id, target) where target is not null and status in ('scheduled', 'running') do nothing");
    expect(claim).toMatch(/status = 'scheduled' and run_after <= now\(\) returning/);
    expect(cancel).toMatch(/status = 'scheduled' returning/);
    expect(finish).toMatch(/and status = 'running'/);
    expect(stale).toMatch(/where .* status = 'running' and started_at </);
  });

  it('migration 019 holds the one-live-action rule the insert relies on', () => {
    const sql = readFileSync('db/migrations/019_admin_actions.sql', 'utf8').replace(/\s+/g, ' ');
    expect(sql).toContain("create unique index if not exists admin_actions_live_target_uniq on admin_actions (chain_id, target) where target is not null and status in ('scheduled', 'running')");
    expect(sql).not.toMatch(/drop |delete /i);
  });
});

it('a promotion approval is pinned to the second the owner saw, because the row is read back without a fraction', async () => {
  await decideCandidate('c1', 'approved', { seenUpdatedAt: '2026-12-20T10:00:00.000Z' });
  expect(db.calls[0].text).toContain("date_trunc('second', updated_at) = date_trunc('second', ?::timestamptz)");
});
