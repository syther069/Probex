import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(join(process.cwd(), 'db', 'migrations', 'accounts', '002_profiles.sql'), 'utf8')
  .split('-- statement').map((s) => s.replace(/^\s*--.*$/gm, '').trim()).filter(Boolean).map((s) => s.replace(/\s+/g, ' ').replace(/;$/, '').toLowerCase());

describe('accounts migration 002: profiles', () => {
  const table = sql.find((s) => s.startsWith('create table if not exists profiles')) ?? '';

  it('keys a profile by its lower case address', () => {
    expect(table).toMatch(/address text primary key check \(address ~ '\^0x\[0-9a-f\]\{40\}\$'\)/);
  });

  it('keeps everything private unless it is switched on', () => {
    for (const column of ['public_profile', 'public_positions', 'public_history', 'public_links']) expect(table).toContain(`${column} boolean not null default false`);
    // There is no switch for the email.
    expect(table).not.toContain('public_email');
  });

  it('makes a username unique whatever its capitals', () => {
    expect(sql).toContain('create unique index if not exists profiles_username_key on profiles (lower(username))');
  });

  it('is additive only', () => {
    for (const s of sql) expect(s).toMatch(/^create (table|unique index) if not exists /);
  });
});
