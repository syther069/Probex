import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const statements = (file: string) =>
  readFileSync(join(process.cwd(), 'db', 'migrations', file), 'utf8')
    .split('-- statement').map((s) => s.replace(/^\s*--.*$/gm, '').trim()).filter(Boolean);
const flat = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

describe('migration 013: V2.1 market fields and the settlement cross-check', () => {
  const sql = statements('013_v2_1_cross_check.sql').map(flat);

  it('adds nullable trading_cutoff and closed_early_at to markets_v2', () => {
    expect(sql).toContain('alter table markets_v2 add column if not exists trading_cutoff bigint');
    expect(sql).toContain('alter table markets_v2 add column if not exists closed_early_at bigint');
  });

  it('creates close_cross_checks keyed by market and provider (pyth or chainlink)', () => {
    const table = sql.find((s) => s.startsWith('create table if not exists close_cross_checks')) ?? '';
    for (const part of ['market_id text not null', "provider text not null check (provider in ('pyth', 'chainlink'))",
      'price double precision not null check (price > 0)', 'observed_at bigint not null', 'close_time bigint not null',
      'primary key (market_id, provider)']) expect(table).toContain(part);
  });

  it('is additive only', () => {
    // No drops or data changes, and nothing makes an existing column required.
    for (const s of sql) expect(s).not.toMatch(/\b(drop|delete|update|truncate)\b|set not null|add column [^,]*not null/);
  });

  it('is mirrored in db/schema.sql', () => {
    const schema = readFileSync(join(process.cwd(), 'db', 'schema.sql'), 'utf8');
    expect(schema).toMatch(/create table if not exists close_cross_checks/i);
    expect(schema).toMatch(/add column if not exists closed_early_at/i);
  });
});
