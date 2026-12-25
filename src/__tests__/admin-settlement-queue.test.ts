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
import { canCloseEarly, groupQueue, listSettlementQueue, proposeBy, settlementStage, siteBehind, STAGE_TITLE, stageTimes, withLiveStates, type SettlementRow } from '@/lib/admin/settlement-queue';
import { decideCandidate } from '@/lib/markets/promotion-queue';
import { getNetwork } from '@/lib/networks';

const DAY = 86_400;
const NOW = 1_800_000_000;
const market = (over: object = {}) => ({ state: 'OPEN', oracleState: 'NONE', closeTime: NOW + DAY, voidAfter: NOW + 10 * DAY, liveness: 7_200, disputeEndsAt: null, ...over });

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

  it('is late once the oracle refuses a proposal: the dispute window and 48 hours must fit before the void time', () => {
    const closed = (over: object) => settlementStage(market({ state: 'CLOSED', voidAfter: NOW + 2 * DAY + 7_200, ...over }), NOW);
    expect(proposeBy(market({ voidAfter: NOW + 2 * DAY + 7_200 }))).toBe(NOW);
    expect([closed({}), closed({ oracleState: 'REQUESTED' })]).toEqual(['request', 'awaiting']);
    expect([closed({ voidAfter: NOW + 2 * DAY + 7_199 }), closed({ voidAfter: NOW + 2 * DAY + 7_199, oracleState: 'REQUESTED' })]).toEqual(['late', 'late']);
    expect(closed({ voidAfter: NOW + 10, oracleState: 'DISPUTED' })).toBe('disputed');
    expect(closed({ voidAfter: NOW + 10, oracleState: 'PROPOSED' })).toBe('proposed');
  });

  it('a proposal is ready to finalize from the second its dispute window ends', () => {
    const at = (disputeEndsAt: number | null) => settlementStage(market({ state: 'CLOSED', oracleState: 'PROPOSED', disputeEndsAt }), NOW);
    expect([at(NOW), at(NOW + 1), at(null)]).toEqual(['finalize', 'proposed', 'proposed']);
  });

  it('puts what needs the owner first: a deadline within a day, then finished windows, then the rest by deadline', () => {
    const row = (marketId: string, over: object) => ({ ...market({ state: 'CLOSED', ...over }), marketId }) as unknown as SettlementRow;
    const late = 2 * DAY + 7_200;
    const groups = groupQueue([
      row('open-late', { state: 'OPEN', closeTime: NOW + 5 * DAY }), row('open-soon', { state: 'OPEN', closeTime: NOW + 60 }),
      row('far', { voidAfter: NOW + late + 6 * DAY }), row('soon', { voidAfter: NOW + late + 3_600, oracleState: 'REQUESTED' }), row('sooner', { voidAfter: NOW + late + 60 }),
      row('void', { voidAfter: NOW }), row('finalize', { oracleState: 'PROPOSED', disputeEndsAt: NOW }),
      row('window-2', { oracleState: 'PROPOSED', disputeEndsAt: NOW + 900 }), row('window-1', { oracleState: 'PROPOSED', disputeEndsAt: NOW + 60 }), row('missed', { voidAfter: NOW + 30 }),
    ], NOW);
    expect(groups.map((g) => [g.title, g.rows.map((r) => r.market.marketId)])).toEqual([
      ['Needs you now', ['sooner', 'soon', 'finalize', 'void', 'far']],
      ['Waiting, nothing to do yet', ['missed', 'window-1', 'window-2']],
      ['Still open, next to close first', ['open-soon', 'open-late']],
    ]);
    expect(groupQueue([], NOW)).toEqual([]);
  });

  it('says how long until a market can be final and until it voids', () => {
    const times = (over: object) => { const m = market({ state: 'CLOSED', ...over }); return stageTimes(m, settlementStage(m, NOW), NOW).map((t) => [t.text, t.at]); };
    expect(times({})).toEqual([
      ['Propose before', NOW + 8 * DAY - 7_200], ['Final 2 hours after you propose, so at the earliest', NOW + 7_200], ['Voids without a result', NOW + 10 * DAY],
    ]);
    expect(times({ liveness: DAY })[1]).toEqual(['Final 24 hours after you propose, so at the earliest', NOW + DAY]);
    expect(times({ oracleState: 'PROPOSED', disputeEndsAt: NOW + 60 })).toEqual([['Can be finalized', NOW + 60]]);
    expect(times({ voidAfter: NOW + 60 })).toEqual([['Can be voided', NOW + 60]]);
    expect(times({ state: 'OPEN' })).toEqual([['Closes', NOW + DAY]]);
    expect(Object.keys(STAGE_TITLE)).toContain('late');
  });

  it('only event and word-watch markets can close early: a price is read at one fixed moment', () => {
    expect(['event', 'word_watch', 'price', null].map((kind) => canCloseEarly({ kind, intentId: 'i' }))).toEqual([true, true, false, false]);
    expect(canCloseEarly({ kind: 'event', intentId: null })).toBe(false);
  });

  it('the chain wins over the index: finished markets leave the list, and an unread one keeps its indexed state', () => {
    const row = (marketAddress: string) => ({ ...market(), marketAddress }) as unknown as SettlementRow;
    const live = new Map([
      ['0xa', { state: 'CLOSED', oracleState: 'PROPOSED', disputeEndsAt: NOW, proposed: 'YES' as const }],
      ['0xb', { state: 'RESOLVED', oracleState: 'SETTLED', disputeEndsAt: null, proposed: null }],
      ['0xc', { state: 'VOIDED', oracleState: 'REQUESTED', disputeEndsAt: null, proposed: null }],
    ]);
    const rows = withLiveStates([row('0xA'), row('0xB'), row('0xC'), row('0xD')], live);
    expect(rows.map((r) => [r.marketAddress, r.state, r.oracleState])).toEqual([['0xA', 'CLOSED', 'PROPOSED'], ['0xD', 'OPEN', 'NONE']]);
    expect(withLiveStates([row('0xA')], null)[0].state).toBe('OPEN');
  });

  it('counts what the public pages do not show yet, but not a market that only reached its close time', () => {
    const row = (marketAddress: string, over: object = {}) => ({ ...market(over), marketAddress }) as unknown as SettlementRow;
    const at = (state: string, oracleState: string) => ({ state, oracleState, disputeEndsAt: null, proposed: null });
    const live = new Map([['0xa', at('RESOLVED', 'SETTLED')], ['0xb', at('VOIDED', 'NONE')], ['0xc', at('CLOSED', 'PROPOSED')], ['0xd', at('CLOSED', 'NONE')], ['0xe', at('OPEN', 'NONE')]]);
    expect(siteBehind(['0xA', '0xB', '0xC', '0xD', '0xE', '0xF'].map((a) => row(a)), live)).toEqual({ finished: 2, moved: 1 });
    expect(siteBehind([row('0xA')], null)).toEqual({ finished: 0, moved: 0 });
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
