import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ listIntents: vi.fn(), decideIntent: vi.fn() }));
vi.mock('@/lib/db', () => ({ getSql: () => { throw new Error('database must not be reached directly'); } }));
vi.mock('@/lib/x-intents-store', () => store);

import { GET } from '@/app/api/ops/intents/route';
import { POST } from '@/app/api/ops/intents/[id]/route';
import { arcChain } from '@/lib/contracts';

const OPS = 'ops-admin-secret-0123456789';
const ID = '11111111-1111-4111-8111-111111111111';
const get = (secret?: string) => new Request('http://localhost/api/ops/intents', {
  headers: secret ? { authorization: `Bearer ${secret}` } : {},
});
const post = (body: unknown, secret: string | null = OPS) => new Request(`http://localhost/api/ops/intents/${ID}`, {
  method: 'POST',
  headers: { ...(secret ? { authorization: `Bearer ${secret}` } : {}), 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
const ctx = (id = ID) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.stubEnv('OPS_ADMIN_SECRET', OPS);
  store.listIntents.mockReset();
  store.decideIntent.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe('GET /api/ops/intents', () => {
  it('requires the operator secret', async () => {
    expect((await GET(get())).status).toBe(401);
    expect((await GET(get('wrong-secret-0123456789x'))).status).toBe(401);
    expect(store.listIntents).not.toHaveBeenCalled();
  });

  it('refuses everything when no secret is configured', async () => {
    vi.stubEnv('OPS_ADMIN_SECRET', '');
    expect((await GET(get(OPS))).status).toBe(503);
  });

  it('lists this chain\'s intents and says which network it is', async () => {
    store.listIntents.mockResolvedValue([{ id: ID }]);
    const res = await GET(get(OPS));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.intents).toEqual([{ id: ID }]);
    expect(body.chainId).toBe(arcChain.id);
    expect(typeof body.testnet).toBe('boolean');
    expect(store.listIntents).toHaveBeenCalledWith(arcChain.id, expect.objectContaining({ limit: expect.any(Number) }));
  });

  it('answers 503 when the table is missing', async () => {
    store.listIntents.mockRejectedValue(new Error('relation "x_intents" does not exist'));
    const res = await GET(get(OPS));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/migration 014/);
  });
});

describe('POST /api/ops/intents/[id]', () => {
  it('requires the operator secret', async () => {
    expect((await POST(post({ decision: 'approved' }, null), ctx())).status).toBe(401);
    expect(store.decideIntent).not.toHaveBeenCalled();
  });

  it('refuses a malformed id', async () => {
    expect((await POST(post({ decision: 'approved' }), ctx('not-an-id'))).status).toBe(400);
    expect(store.decideIntent).not.toHaveBeenCalled();
  });

  it('refuses a bad decision or bad edits', async () => {
    expect((await POST(post({ decision: 'publish' }), ctx())).status).toBe(400);
    expect((await POST(post({ decision: 'approved', edits: { question: 'q'.repeat(301) } }), ctx())).status).toBe(400);
    expect((await POST(post({ decision: 'approved', edits: { sourceUrl: 'https://x' } }), ctx())).status).toBe(400);
    expect(store.decideIntent).not.toHaveBeenCalled();
  });

  it('approves with edits on this chain and reports how many rows moved', async () => {
    store.decideIntent.mockResolvedValue(3);
    const res = await POST(post({ decision: 'approved', edits: { question: ' New Q? ' } }), ctx());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: ID, status: 'approved', changed: 3 });
    expect(store.decideIntent).toHaveBeenCalledWith(arcChain.id, ID, 'approved', { question: 'New Q?' });
  });

  it('answers 409 when nothing was waiting', async () => {
    store.decideIntent.mockResolvedValue(0);
    expect((await POST(post({ decision: 'rejected' }), ctx())).status).toBe(409);
  });

  it('answers 409 with a clear message when an edit duplicates a live question', async () => {
    store.decideIntent.mockRejectedValue(Object.assign(new Error('duplicate key value violates unique constraint "x_intents_live_question_uniq"'), { code: '23505' }));
    const res = await POST(post({ decision: 'approved', edits: { question: 'Dup?' } }), ctx());
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/already live/);
  });

  it('answers 503 on other store errors without leaking them', async () => {
    store.decideIntent.mockRejectedValue(new Error('connection to secret-host failed'));
    const res = await POST(post({ decision: 'approved' }), ctx());
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toContain('secret-host');
  });
});
