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

describe('the test workflow', () => {
  const jobs = (parse(readFileSync(join(DIR, 'test.yml'), 'utf8')) as { jobs: Record<string, { needs?: unknown; strategy?: { matrix: { include: Record<string, string>[] } }; steps: { run?: string }[] }> }).jobs;

  it('no check waits for another one, so a dependency warning never hides the tests', () => {
    for (const [name, job] of Object.entries(jobs)) expect(job.needs, name).toBeUndefined();
    const withAudit = Object.entries(jobs).filter(([, job]) => job.steps.some((s) => s.run?.includes('audit:baseline')));
    expect(withAudit.map(([name]) => name)).toEqual(['audit']);
  });

  it('runs every test file of the Rust server with the database and the chain', () => {
    const named = jobs.exchange.strategy!.matrix.include.flatMap((p) => [...(p.tests ?? '').matchAll(/--test (\w+)/g)].map((m) => m[1])).sort();
    expect(named).toEqual(readdirSync(join('mainnet', 'server', 'tests')).filter((f) => f.endsWith('.rs')).map((f) => f.slice(0, -3)).sort());
  });

  it('runs every contract test: the last part is all that the others leave out', () => {
    const parts = jobs.contracts.strategy!.matrix.include.map((p) => p.tests);
    const named = parts.slice(0, -1).map((p) => /^--match-path "test\/(\w+)\/\*"$/.exec(p)?.[1]);
    expect(named).not.toContain(undefined);
    expect(parts.at(-1)).toBe(`--no-match-path "test/{${named.join(',')}}/*"`);
  });
});
