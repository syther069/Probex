import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * Rebuild plan Phase 1 task 7: read-only cron jobs and transaction-signing cron jobs run in separate workflows,
 * with separate secrets, each endpoint in its own job so one failure or slow call never blocks the others.
 */
const workflow = (name: string) => {
  const path = join(process.cwd(), '.github', 'workflows', name);
  return { text: existsSync(path) ? readFileSync(path, 'utf8') : '', doc: existsSync(path) ? parse(readFileSync(path, 'utf8')) : null };
};
/** Endpoints a workflow calls: its matrix entries (URL built from matrix.endpoint) plus any literal cron URLs. */
type Job = { strategy?: { matrix?: { include?: { endpoint: string }[] } } };
const endpoints = (wf: { text: string; doc: { jobs?: Record<string, Job> } | null }) => {
  const fromMatrix = Object.values(wf.doc?.jobs ?? {}).flatMap((job) => (job.strategy?.matrix?.include ?? []).map((i) => i.endpoint));
  const literal = [...wf.text.matchAll(/\/api\/cron\/([a-z0-9-]+)/g)].map((m) => m[1]);
  return [...new Set([...fromMatrix, ...literal])].sort();
};

// settle-external-markets is read-only (no signer; ENABLE_EXTERNAL_SETTLEMENT_SYNC), so it stays on CRON_SECRET.
// promotion-queue only writes candidates to the database (ENABLE_PROMOTION_QUEUE); publishing stays on the signing route.
const READ_ONLY = ['evidence-packs', 'index', 'index-v2', 'index-v2_1', 'index-v3', 'price-moves', 'promotion-queue', 'settle-external-markets', 'signals', 'trend-drafts', 'x-intents', 'x-pulse'];
const SIGNING_MATRIX = ['anchor-signals', 'console-actions', 'maintain-v2', 'promote-live-markets'];
// x-intents-publish runs hourly in its own job, not in the 5-minute matrix.
const SIGNING = [...SIGNING_MATRIX, 'x-intents-publish'].sort();

describe('every cron call names its network (mainnet plan PR 6)', () => {
  it.each(['indexer.yml', 'operations.yml', 'settle-v2.yml'])('%s puts ?network= on every cron URL', (name) => {
    const { text } = workflow(name);
    const urls = [...text.matchAll(/^\s+[A-Z_0-9]*URL: (.+)$/gm)].map((m) => m[1]);
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) expect(url).toContain("/api/cron/");
    for (const url of urls) expect(url.endsWith("?network=${{ vars.PROBEX_NETWORK || 'testnet' }}")).toBe(true);
  });
});

describe('indexer.yml (read-only jobs)', () => {
  const wf = workflow('indexer.yml');
  const { text, doc } = wf;

  it('calls exactly the read-only endpoints, through a URL built from the matrix', () => {
    expect(endpoints(wf)).toEqual(READ_ONLY);
    expect(text).toContain("${{ vars.PROBEX_BASE_URL || 'https://arc-signal.xyz' }}/api/cron/${{ matrix.endpoint }}?network=${{ vars.PROBEX_NETWORK || 'testnet' }}");
  });

  it('never calls migrate-index, maintain or any signing endpoint', () => {
    for (const e of ['migrate-index', 'maintain', ...SIGNING, 'settle-v2', 'generate', 'resolve']) {
      expect(endpoints(wf)).not.toContain(e);
    }
  });

  it('uses only CRON_SECRET', () => {
    expect(text).toContain('secrets.CRON_SECRET');
    expect(text).not.toContain('secrets.CRON_SIGNING_SECRET');
  });

  it('runs one job per endpoint, independent of each other', () => {
    const job = doc.jobs.cron;
    expect(job.strategy['fail-fast']).toBe(false);
    expect(job.strategy.matrix.include.map((i: { endpoint: string }) => i.endpoint).sort()).toEqual(READ_ONLY);
    for (const item of job.strategy.matrix.include) expect(item['max-time']).toBeGreaterThan(0);
  });
});

describe('operations.yml (jobs that can sign transactions)', () => {
  const wf = workflow('operations.yml');
  const { text, doc } = wf;

  it('calls exactly the signing endpoints, one job each', () => {
    expect(doc, 'operations.yml is missing').not.toBeNull();
    expect(endpoints(wf)).toEqual(SIGNING);
    expect(doc.jobs.cron.strategy['fail-fast']).toBe(false);
    expect(doc.jobs.cron.strategy.matrix.include.map((i: { endpoint: string }) => i.endpoint).sort()).toEqual(SIGNING_MATRIX);
  });

  it('publishes approved X Intents hourly in its own job, without a retry, and keeps it out of the 5-minute matrix run', () => {
    const crons = doc.on.schedule.map((s: { cron: string }) => s.cron);
    expect(crons).toEqual(['*/5 * * * *', '17 * * * *']);
    expect(doc.jobs.cron.if).toBe("github.event.schedule != '17 * * * *'");
    const job = doc.jobs['x-intents-publish'];
    expect(job.if).toBe("github.event.schedule == '17 * * * *' || github.event_name == 'workflow_dispatch'");
    const run = job.steps[0].run as string;
    expect(job.steps[0].env.URL).toBe("${{ vars.PROBEX_BASE_URL || 'https://arc-signal.xyz' }}/api/cron/x-intents-publish?network=${{ vars.PROBEX_NETWORK || 'testnet' }}");
    expect(job.steps[0].env.CRON_SIGNING_SECRET).toBe('${{ secrets.CRON_SIGNING_SECRET }}');
    expect(run).toContain('--retry 0');
    expect(run).toContain('--max-time 75');
  });

  it('never retries promote-live-markets (a retry after a timeout overlaps a run that is still creating markets) and waits past its 60s limit', () => {
    const promote = doc.jobs.cron.strategy.matrix.include.find((i: { endpoint: string }) => i.endpoint === 'promote-live-markets');
    expect(promote.retry).toBe(0);
    expect(promote['max-time']).toBeGreaterThan(60);
    expect(text).toContain('--retry ${{ matrix.retry }}');
    expect(text).toContain('--max-time ${{ matrix.max-time }}');
  });

  it('never retries console-actions and waits past its 120s limit (a run can still be waiting for a receipt)', () => {
    const actions = doc.jobs.cron.strategy.matrix.include.find((i: { endpoint: string }) => i.endpoint === 'console-actions');
    expect(actions.retry).toBe(0);
    expect(actions['max-time']).toBeGreaterThan(120);
    expect(doc.jobs.cron['timeout-minutes'] * 60).toBeGreaterThan(actions['max-time']);
  });

  it('uses only CRON_SIGNING_SECRET', () => {
    expect(text).toContain('secrets.CRON_SIGNING_SECRET');
    expect(text).not.toMatch(/secrets\.CRON_SECRET\b/);
  });
});

describe('settle-v2.yml', () => {
  it('uses the signing secret, because settle-v2 signs result proposals', () => {
    const { text } = workflow('settle-v2.yml');
    expect(text).toContain('secrets.CRON_SIGNING_SECRET');
    expect(text).not.toMatch(/secrets\.CRON_SECRET\b/);
  });
});
