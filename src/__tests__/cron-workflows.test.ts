import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * Owner's decision (2026-12-23): nothing runs on a schedule. Settling, publishing and updating the site are done by the
 * owner. A schedule in a workflow or in vercel.json would bring the automatic jobs back unnoticed.
 */
const DIR = join(process.cwd(), '.github', 'workflows');
const workflows = readdirSync(DIR).filter((name) => /\.ya?ml$/.test(name));

describe('no scheduled jobs', () => {
  it('keeps the test workflow', () => {
    expect(workflows).toContain('test.yml');
  });

  it.each(workflows)('%s has no schedule and calls no job route', (name) => {
    const text = readFileSync(join(DIR, name), 'utf8');
    const on = (parse(text) as { on: unknown }).on;
    const events = typeof on === 'string' ? [on] : Array.isArray(on) ? on : Object.keys(on as object);
    expect(events).not.toContain('schedule');
    expect(text).not.toContain('/api/cron/');
  });

  it('vercel.json has no crons', () => {
    expect(JSON.parse(readFileSync(join(process.cwd(), 'vercel.json'), 'utf8'))).not.toHaveProperty('crons');
  });
});
