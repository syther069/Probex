import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.NEXT_PUBLIC_ARC_NETWORK = 'testnet'; });

// The job is mocked: these tests read only what the route hands it. No Grok call, no database.
const job = vi.hoisted(() => ({ runXIntents: vi.fn<(deps: XIntentsJobDeps) => Promise<unknown>>(async () => ({ ok: true })) }));
vi.mock('@/lib/cron-auth', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authorizeCronRequest: () => ({ ok: true, secret: 's', network: 'testnet' }),
}));
vi.mock('@/lib/xai', async (importOriginal) => ({ ...(await importOriginal<object>()), xaiConfigured: () => true }));
vi.mock('@/lib/x-intents-job', async (importOriginal) => ({ ...(await importOriginal<object>()), runXIntents: job.runXIntents }));
vi.mock('@/lib/x-intents-budget', () => ({ xIntentsBudget: () => undefined }));

import { POST } from '@/app/api/cron/x-intents/route';
import * as store from '@/lib/x-intents-store';
import type { XIntentsJobDeps } from '@/lib/x-intents-job';

const lastDeps = () => job.runXIntents.mock.calls.at(-1)?.[0] as XIntentsJobDeps;

describe('/api/cron/x-intents pass selection', () => {
  beforeEach(() => { process.env.ENABLE_X_INTENTS = 'true'; job.runXIntents.mockClear(); });
  afterEach(() => { delete process.env.ENABLE_X_INTENTS; });

  it('runs a scan by default', async () => {
    await POST(new Request('http://localhost/api/cron/x-intents', { method: 'POST' }));
    expect(lastDeps().pass).toBe('scan');
  });

  it('?pass=enrich runs the enrich pass with the enrich store functions', async () => {
    await POST(new Request('http://localhost/api/cron/x-intents?pass=enrich', { method: 'POST' }));
    const deps = lastDeps();
    expect(deps.pass).toBe('enrich');
    expect(deps.store.latestRun).toBe(store.latestRun);
    expect(deps.store.scanRunDrafts).toBe(store.scanRunDrafts);
    expect(deps.store.claimResearch).toBe(store.claimResearch);
    expect(deps.store.saveResearch).toBe(store.saveResearch);
    expect(deps.store.takeGrokSlot).toBe(store.takeGrokSlot);
    expect(deps.scanRunId).toBeNull();
  });

  it('&run= names the scan run to research; anything but a run id is ignored', async () => {
    const id = '5e124d1d-a4a1-4c11-a9da-73930edcafb4';
    await POST(new Request(`http://localhost/api/cron/x-intents?pass=enrich&run=${id}`, { method: 'POST' }));
    expect(lastDeps().scanRunId).toBe(id);
    await POST(new Request("http://localhost/api/cron/x-intents?pass=enrich&run=1'%20or%201=1", { method: 'POST' }));
    expect(lastDeps().scanRunId).toBeNull();
  });

  describe('X_INTENTS_ENRICH_AUTO', () => {
    afterEach(() => { delete process.env.X_INTENTS_ENRICH_AUTO; job.runXIntents.mockReset(); job.runXIntents.mockImplementation(async () => ({ ok: true })); });

    it('off (default): a scheduled call whose scan is not due does only that', async () => {
      job.runXIntents.mockImplementation(async () => ({ skipped: 'A run started within the last 4 hours (x)' }));
      await POST(new Request('http://localhost/api/cron/x-intents', { method: 'POST' }));
      expect(job.runXIntents).toHaveBeenCalledTimes(1);
    });

    it('on: a scheduled call whose scan is not due runs the enrich pass for the newest scan run', async () => {
      process.env.X_INTENTS_ENRICH_AUTO = 'true';
      job.runXIntents.mockImplementation(async (deps) => (deps.pass === 'scan' ? { skipped: 'A run started within the last 4 hours (x)' } : { research: { claimed: 1 } }));
      const res = await POST(new Request('http://localhost/api/cron/x-intents', { method: 'POST' }));
      expect(job.runXIntents.mock.calls.map((c) => c[0].pass)).toEqual(['scan', 'enrich']);
      expect(await res.json()).toMatchObject({ skipped: expect.stringMatching(/A run started/), enrich: { research: { claimed: 1 } } });
    });

    it('on: a scan that ran (or was skipped for another reason) is not followed by an enrich pass', async () => {
      process.env.X_INTENTS_ENRICH_AUTO = 'true';
      job.runXIntents.mockImplementation(async () => ({ skipped: 'Budget mode exhausted: no paid X Intents call this run' }));
      await POST(new Request('http://localhost/api/cron/x-intents', { method: 'POST' }));
      expect(job.runXIntents).toHaveBeenCalledTimes(1);
    });
  });

  it('any other pass value is a scan', async () => {
    await POST(new Request('http://localhost/api/cron/x-intents?pass=everything', { method: 'POST' }));
    expect(lastDeps().pass).toBe('scan');
  });

  it('does nothing while ENABLE_X_INTENTS is off', async () => {
    delete process.env.ENABLE_X_INTENTS;
    const res = await POST(new Request('http://localhost/api/cron/x-intents?pass=enrich', { method: 'POST' }));
    expect(await res.json()).toMatchObject({ skipped: true });
    expect(job.runXIntents).not.toHaveBeenCalled();
  });
});
