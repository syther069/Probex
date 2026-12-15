import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.NEXT_PUBLIC_ARC_NETWORK = 'testnet'; });

// The job is mocked: these tests read only what the route hands it. No Grok call, no database.
const job = vi.hoisted(() => ({ runXIntents: vi.fn<(deps: XIntentsJobDeps) => Promise<unknown>>(async () => ({ ok: true })) }));
vi.mock('@/lib/cron-auth', () => ({ authorizeCronRequest: () => ({ ok: true, secret: 's' }) }));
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
    expect(deps.store.claimDraftsForEnrich).toBe(store.claimDraftsForEnrich);
    expect(deps.store.addGrokAttempt).toBe(store.addGrokAttempt);
    expect(deps.store.setShadowEvidence).toBe(store.setShadowEvidence);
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
