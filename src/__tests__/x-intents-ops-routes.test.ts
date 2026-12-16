import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ listIntents: vi.fn(), decideIntent: vi.fn(), getIntent: vi.fn(), ladderSteps: vi.fn() }));
const rules = vi.hoisted(() => ({ validateWording: vi.fn() }));
vi.mock('@/lib/db', () => ({ getSql: () => { throw new Error('database must not be reached directly'); } }));
vi.mock('@/lib/x-intents-store', () => store);
vi.mock('@/lib/x-intents-rules', async (importOriginal) => ({ ...(await importOriginal<object>()), ...rules }));

import { GET } from '@/app/api/ops/intents/route';
import { POST } from '@/app/api/ops/intents/[id]/route';
import { arcChain } from '@/lib/contracts';
import { activeArcNetwork } from '@/lib/arc-network';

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
const stored = (over: Record<string, unknown> = {}) => ({
  id: ID, chainId: arcChain.id, status: 'draft', kind: 'event', ladderId: null, ladderStep: null, topic: 'Shutdown',
  question: 'Will OPM report offices closed?', rule: 'YES if the OPM page says closed.', ifUnclear: 'NO',
  sourceName: 'OPM', sourceUrl: 'https://www.opm.gov/status', deadline: '2026-12-12', deadlineTime: null, ...over,
});

beforeEach(() => {
  // The stored intent closes 2026-12-12 23:59:59Z: inside the 24 h to 45 day window at this time.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-10T00:00:00Z'));
  vi.stubEnv('OPS_ADMIN_SECRET', OPS);
  store.listIntents.mockReset();
  store.decideIntent.mockReset();
  store.getIntent.mockReset();
  store.getIntent.mockResolvedValue(stored());
  store.ladderSteps.mockReset();
  store.ladderSteps.mockResolvedValue([]);
  rules.validateWording.mockReset();
  rules.validateWording.mockReturnValue({ ok: true });
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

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

  it('re-validates edited wording against the stored row on this network before deciding', async () => {
    store.decideIntent.mockResolvedValue(1);
    await POST(post({ decision: 'approved', edits: { rule: 'YES if the OPM status page says closed.' } }), ctx());
    expect(store.getIntent).toHaveBeenCalledWith(arcChain.id, ID);
    expect(rules.validateWording).toHaveBeenCalledWith(
      expect.objectContaining({ question: 'Will OPM report offices closed?', rule: 'YES if the OPM status page says closed.', ifUnclear: 'NO', sourceName: 'OPM' }),
      { network: activeArcNetwork.id },
    );
  });

  it('refuses edited wording that fails validation, with the reasons, and decides nothing', async () => {
    rules.validateWording.mockReturnValue({ ok: false, reasons: ['harm: deaths, injuries, attacks or violence are never a market'] });
    const res = await POST(post({ decision: 'approved', edits: { question: 'Will the attack kill anyone?' } }), ctx());
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/wording/i);
    expect(body.reasons).toEqual(['harm: deaths, injuries, attacks or violence are never a market']);
    expect(store.decideIntent).not.toHaveBeenCalled();
  });

  it('answers 409 when an edited intent is not found, without validating or deciding', async () => {
    store.getIntent.mockResolvedValue(null);
    const res = await POST(post({ decision: 'approved', edits: { question: 'New Q?' } }), ctx());
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('Intent not found, already decided, or older than 12 hours');
    expect(rules.validateWording).not.toHaveBeenCalled();
    expect(store.decideIntent).not.toHaveBeenCalled();
  });

  it('refuses question or rule edits on a price intent, allows ifUnclear', async () => {
    store.getIntent.mockResolvedValue(stored({
      kind: 'price', symbol: 'BTC', threshold: 100000, deadlineTime: '2026-12-12T16:00:00Z',
      question: 'Will Bitcoin (BTC) be at or above $100,000 at 16:00 UTC on December 12, 2026?',
      rule: 'YES if the CoinGecko USD price of BTC is at or above $100,000 at 16:00 UTC on December 12, 2026. NO otherwise.',
    }));
    for (const edits of [{ question: 'Will BTC be below $100,000?' }, { rule: 'YES if BTC is below.' }]) {
      const res = await POST(post({ decision: 'approved', edits }), ctx());
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('Price wording cannot be edited; reject it and let the next scan redraft it.');
    }
    expect(store.decideIntent).not.toHaveBeenCalled();
    store.decideIntent.mockResolvedValue(1);
    expect((await POST(post({ decision: 'approved', edits: { ifUnclear: 'UNDETERMINED' } }), ctx())).status).toBe(200);
  });

  it('refuses wording edits on a ladder step', async () => {
    store.getIntent.mockResolvedValue(stored({ ladderId: 'lad-1', ladderStep: 1 }));
    const res = await POST(post({ decision: 'approved', edits: { ifUnclear: 'NO' } }), ctx());
    expect(res.status).toBe(400);
    expect(store.decideIntent).not.toHaveBeenCalled();
  });

  it('loads the row only to re-check the window for an approval without edits, and nothing for a rejection', async () => {
    store.decideIntent.mockResolvedValue(1);
    await POST(post({ decision: 'approved' }), ctx());
    await POST(post({ decision: 'rejected', edits: { question: 'Ignored?' } }), ctx());
    expect(store.getIntent).toHaveBeenCalledTimes(1);
    expect(rules.validateWording).not.toHaveBeenCalled();
    expect(store.decideIntent).toHaveBeenCalledTimes(2);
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

describe('POST /api/ops/intents/[id]: the outcome window is checked again on every approval', () => {
  afterEach(() => vi.useRealTimers());
  it('refuses approving an intent whose outcome is now under 24 hours away, edited or not', async () => {
    vi.stubEnv('X_INTENTS_V2', 'true');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-12T00:00:00Z'));
    store.getIntent.mockResolvedValue(stored({ deadline: '2026-12-12', deadlineTime: null })); // closes 23:59:59Z, under 24 h
    const res = await POST(post({ decision: 'approved' }), ctx());
    expect(res.status).toBe(400);
    expect((await res.json()).reasons).toEqual([expect.stringContaining('at least 24 hours')]);
    expect(store.decideIntent).not.toHaveBeenCalled();
  });

  it('approves when the outcome is inside the window, and rejecting never needs the check', async () => {
    vi.stubEnv('X_INTENTS_V2', 'true');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T00:00:00Z'));
    store.decideIntent.mockResolvedValue(1);
    expect((await POST(post({ decision: 'approved' }), ctx())).status).toBe(200);
    store.getIntent.mockResolvedValue(stored({ deadline: '2026-12-01' }));
    expect((await POST(post({ decision: 'rejected' }), ctx())).status).toBe(200);
  });

  it('without the switch the 24 hour minimum applies too (a draft can cross it while it waits for review)', async () => {
    vi.setSystemTime(new Date('2026-12-12T00:00:00Z'));
    const res = await POST(post({ decision: 'approved' }), ctx());
    expect(res.status).toBe(400);
    expect((await res.json()).reasons).toEqual(['deadline must be 24 hours to 45 days out']);
    expect(store.decideIntent).not.toHaveBeenCalled();
  });

  it('without the switch a deadline more than 45 days out is refused at approval', async () => {
    store.getIntent.mockResolvedValue(stored({ deadline: '2027-02-01' }));
    expect((await POST(post({ decision: 'approved' }), ctx())).status).toBe(400);
  });
});

describe('POST /api/ops/intents/[id]: price terms are checked on every approval', () => {
  const price = (question: string) => stored({
    kind: 'price', symbol: 'BTC', threshold: 100_000, deadline: '2026-12-31', deadlineTime: '2026-12-31T00:00:00.000Z',
    question, rule: 'YES if the CoinGecko USD price of BTC is at or above $100,000 at 00:00 UTC on December 31, 2026. NO otherwise.',
    sourceName: 'CoinGecko', sourceUrl: 'https://www.coingecko.com/en/coins/bitcoin',
  });

  it('refuses a stored price draft whose wording contradicts the oracle, even without edits', async () => {
    store.getIntent.mockResolvedValue(price('Will Bitcoin be at or above $100,000 at 09:00 ET on December 31, 2026?'));
    const res = await POST(post({ decision: 'approved' }), ctx());
    expect(res.status).toBe(400);
    expect((await res.json()).reasons.join(' ')).toMatch(/09:00 ET/);
    expect(store.decideIntent).not.toHaveBeenCalled();
  });

  it('approves a price draft whose wording matches the oracle', async () => {
    store.getIntent.mockResolvedValue(price('Will Bitcoin (BTC) be at or above $100,000 at 00:00 UTC on December 31, 2026?'));
    store.decideIntent.mockResolvedValue(1);
    expect((await POST(post({ decision: 'approved' }), ctx())).status).toBe(200);
  });
});

describe('POST /api/ops/intents/[id]: settlement conflicts by severity (independent audit follow-up)', () => {
  const conflicted = (verdict: string) => stored({
    evidence: { shadow: { sourceCheck: { status: 'done', value: { verdict, reasons: ['published 2026-12-10T12:40:00Z, before trading closes 2026-12-10T13:30:00Z'] } } } },
  });

  it('a confirmed contradiction is refused even with the acknowledgement, saying why, and decides nothing', async () => {
    for (const verdict of ['before_close', 'schedule_mismatch', 'indicator_mismatch', 'reference_period_mismatch']) {
      store.getIntent.mockResolvedValue(conflicted(verdict));
      const res = await POST(post({ decision: 'approved', acknowledgeConflict: true }), ctx());
      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body).toMatchObject({ blocking: true, reasons: [expect.any(String)] });
      expect(body.needsAcknowledgement).toBeUndefined();
    }
    expect(store.decideIntent).not.toHaveBeenCalled();
  });

  it('a blocked draft can still be rejected', async () => {
    store.getIntent.mockResolvedValue(conflicted('before_close'));
    store.decideIntent.mockResolvedValue(1);
    expect((await POST(post({ decision: 'rejected' }), ctx())).status).toBe(200);
  });

  it('uncertain or incomplete evidence needs the acknowledgement, then approves', async () => {
    store.decideIntent.mockResolvedValue(1);
    for (const verdict of ['partial', 'cannot_tell', 'not_found']) {
      store.getIntent.mockResolvedValue(conflicted(verdict));
      const res = await POST(post({ decision: 'approved' }), ctx());
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ needsAcknowledgement: true });
      expect((await POST(post({ decision: 'approved', acknowledgeConflict: true }), ctx())).status).toBe(200);
    }
  });

  it('a confirmed check needs nothing', async () => {
    store.decideIntent.mockResolvedValue(1);
    store.getIntent.mockResolvedValue(conflicted('confirmed'));
    expect((await POST(post({ decision: 'approved' }), ctx())).status).toBe(200);
  });

  it('an edit that makes the question and rule disagree is blocked', async () => {
    store.getIntent.mockResolvedValue(stored({ question: 'Will US unemployment be at or above 4.5% in November 2026?', rule: 'YES if the rate is at or above 4.5%. NO otherwise.' }));
    store.decideIntent.mockResolvedValue(1);
    const res = await POST(post({ decision: 'approved', acknowledgeConflict: true, edits: { rule: 'YES if the rate is above 4.6%. NO otherwise.' } }), ctx());
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ blocking: true, reasons: expect.arrayContaining([expect.stringMatching(/contradictory threshold/)]) });
    expect(store.decideIntent).not.toHaveBeenCalled();
  });
});

describe('POST /api/ops/intents/[id]: every ladder step is reviewed', () => {
  it('reads every step of the ladder and blocks when a later step contradicts its settlement terms, acknowledged or not', async () => {
    store.getIntent.mockResolvedValue(stored({ ladderId: 'lad-9', ladderStep: 1 }));
    store.ladderSteps.mockResolvedValue([
      stored({ ladderId: 'lad-9', ladderStep: 1 }),
      stored({ id: '22222222-2222-4222-8222-222222222222', ladderId: 'lad-9', ladderStep: 2,
        evidence: { quality: { hardRejections: ['settlement: the source reports another period'] } } }),
    ]);
    store.decideIntent.mockResolvedValue(2);
    const res = await POST(post({ decision: 'approved' }), ctx());
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ blocking: true, reasons: [expect.stringMatching(/^step 2: settlement terms contradict the oracle/)] });
    expect(store.ladderSteps).toHaveBeenCalledWith(arcChain.id, 'lad-9');
    expect((await POST(post({ decision: 'approved', acknowledgeConflict: true }), ctx())).status).toBe(409);
    expect(store.decideIntent).not.toHaveBeenCalled();
  });

  it('a later step with only a warning needs the acknowledgement for the whole ladder', async () => {
    store.getIntent.mockResolvedValue(stored({ ladderId: 'lad-9', ladderStep: 1 }));
    store.ladderSteps.mockResolvedValue([
      stored({ ladderId: 'lad-9', ladderStep: 1 }),
      stored({ id: '22222222-2222-4222-8222-222222222222', ladderId: 'lad-9', ladderStep: 2,
        evidence: { shadow: { sourceCheck: { status: 'done', value: { verdict: 'not_found', reasons: ['no page'] } } } } }),
    ]);
    store.decideIntent.mockResolvedValue(2);
    const res = await POST(post({ decision: 'approved' }), ctx());
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ needsAcknowledgement: true, reasons: [expect.stringMatching(/^step 2: uncertain/)] });
    expect((await POST(post({ decision: 'approved', acknowledgeConflict: true }), ctx())).status).toBe(200);
  });
});
