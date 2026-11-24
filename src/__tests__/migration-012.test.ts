import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXTERNAL_SETTLEMENT_SCHEMA } from '@/lib/markets/externalSettlement';

const statements = (file: string) =>
  readFileSync(join(process.cwd(), 'db', 'migrations', file), 'utf8')
    .split('-- statement').map((s) => s.replace(/^\s*--.*$/gm, '').trim()).filter(Boolean);
const flat = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

describe('migration 012: operator promotion queue', () => {
  const sql = statements('012_promotion_queue.sql');

  it('creates promotion_candidates with the queue statuses and one row per live market per chain', () => {
    const table = flat(sql.find((s) => /create table if not exists promotion_candidates/i.test(s)) ?? '');
    expect(table).toContain("status text not null default 'queued' check (status in ('queued', 'approved', 'publishing', 'rejected', 'published', 'failed', 'expired'))");
    for (const column of ['chain_id numeric(78, 0) not null', 'live_market_id text not null', 'close_time timestamptz', 'quality jsonb not null',
      'other_venues jsonb not null', 'odds_gap_points numeric', 'match_confirmed boolean not null default false', 'decided_at timestamptz',
      'published_market_id text', 'last_error text']) {
      expect(table).toContain(column);
    }
    expect(table).toContain('unique (chain_id, live_market_id)');
    expect(sql.some((s) => /create index if not exists promotion_candidates_queue_idx on promotion_candidates \(chain_id, status, odds_gap_points desc/i.test(flat(s)))).toBe(true);
  });

  it('records external_market_settlements exactly as the live table (it was only defined in TypeScript)', () => {
    for (const ddl of EXTERNAL_SETTLEMENT_SCHEMA) expect(sql.map(flat)).toContain(flat(ddl));
  });

  it('is additive only', () => {
    for (const s of sql) expect(s).not.toMatch(/\b(drop|delete|update|truncate|alter)\b/i);
  });

  it('is mirrored in db/schema.sql', () => {
    const schema = readFileSync(join(process.cwd(), 'db', 'schema.sql'), 'utf8');
    expect(schema).toMatch(/create table if not exists promotion_candidates/i);
    expect(schema).toMatch(/create table if not exists external_market_settlements/i);
  });
});

describe('migration 012: publishing state', () => {
  it('allows the publishing status used to claim a candidate', () => {
    const sql = readFileSync(join(process.cwd(), 'db', 'migrations', '012_promotion_queue.sql'), 'utf8');
    expect(sql).toMatch(/'queued', 'approved', 'publishing', 'rejected', 'published', 'failed', 'expired'/);
  });
});
