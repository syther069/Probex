import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const statements = (file: string) =>
  readFileSync(join(process.cwd(), 'db', 'migrations', file), 'utf8')
    .split('-- statement').map((s) => s.replace(/^\s*--.*$/gm, '').trim()).filter(Boolean);

describe('migration 010: chain scope for markets_index', () => {
  const sql = statements('010_markets_index_chain.sql');

  it('adds a nullable chain_id column and a chain-first index, and nothing else', () => {
    expect(sql).toHaveLength(2);
    expect(sql[0]).toMatch(/^alter table markets_index add column if not exists chain_id numeric\(78, ?0\)$/i);
    expect(sql[1]).toMatch(/^create index if not exists markets_index_chain_idx on markets_index \(chain_id, resolved, resolution_time desc\)$/i);
  });

  it('is additive only: no drops, deletes, updates or NOT NULL (that waits for migration 011 after the backfill)', () => {
    for (const s of sql) expect(s).not.toMatch(/\b(drop|delete|update|truncate|not null)\b/i);
  });

  it('is followed by 011, which only makes chain_id NOT NULL (after the backfill)', () => {
    expect(statements('011_markets_index_chain_not_null.sql')).toEqual(['alter table markets_index alter column chain_id set not null']);
  });

  it('is mirrored in db/schema.sql', () => {
    const schema = readFileSync(join(process.cwd(), 'db', 'schema.sql'), 'utf8');
    expect(schema).toMatch(/alter table markets_index add column if not exists chain_id numeric\(78, ?0\)/i);
    expect(schema).toMatch(/markets_index_chain_idx/);
  });
});
