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
import { canCloseEarly, closeToVoid, listSettlementQueue, settlementStage, STAGE_ORDER, STAGE_TITLE, withLiveStates, type SettlementRow } from '@/lib/admin/settlement-queue';
import { decideCandidate } from '@/lib/markets/promotion-queue';
import { getNetwork } from '@/lib/networks';

const DAY = 86_400;
const NOW = 1_800_000_000;
const market = (over: object = {}) => ({ state: 'OPEN', oracleState: 'NONE', closeTime: NOW + DAY, voidAfter: NOW + 10 * DAY, disputeEndsAt: null, ...over });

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

  it('a proposal is ready to finalize from the second its dispute window ends', () => {
    const at = (disputeEndsAt: number | null) => settlementStage(market({ state: 'CLOSED', oracleState: 'PROPOSED', disputeEndsAt }), NOW);
    expect([at(NOW), at(NOW + 1), at(null)]).toEqual(['finalize', 'proposed', 'proposed']);
  });

  it('only event and word-watch markets can close early: a price is read at one fixed moment', () => {
    expect(['event', 'word_watch', 'price', null].map((kind) => canCloseEarly({ kind, intentId: 'i' }))).toEqual([true, true, false, false]);
    expect(canCloseEarly({ kind: 'event', intentId: null })).toBe(false);
  });

  it('the chain wins over the index: finished markets leave the list, and an unread one keeps its indexed state', () => {
    const row = (marketAddress: string) => ({ ...market(), marketAddress }) as unknown as SettlementRow;
    const live = new Map([
      ['0xa', { state: 'CLOSED', oracleState: 'PROPOSED', disputeEndsAt: NOW }],
      ['0xb', { state: 'RESOLVED', oracleState: 'SETTLED', disputeEndsAt: null }],
      ['0xc', { state: 'VOIDED', oracleState: 'REQUESTED', disputeEndsAt: null }],
    ]);
    const rows = withLiveStates([row('0xA'), row('0xB'), row('0xC'), row('0xD')], live);
    expect(rows.map((r) => [r.marketAddress, r.state, r.oracleState])).toEqual([['0xA', 'CLOSED', 'PROPOSED'], ['0xD', 'OPEN', 'NONE']]);
    expect(withLiveStates([row('0xA')], null)[0].state).toBe('OPEN');
  });

  it('lists every unfinished market, open ones too: nothing settles by itself, so the owner must see what closes next', async () => {
    await listSettlementQueue('testnet');
    expect(db.calls[0].text).toContain("m.market_state in ('OPEN', 'CLOSED') order by m.void_after");
  });

  it('reads V2.1 markets of one chain, told apart by their trading cutoff (V2 has the same protocol version)', async () => {
    await listSettlementQueue('testnet');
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
