import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ decideIntent: vi.fn(), getIntent: vi.fn(), ladderSteps: vi.fn() }));
const rules = vi.hoisted(() => ({ validateWording: vi.fn() }));
vi.mock('@/lib/db', () => ({ getSql: () => { throw new Error('database must not be reached directly'); } }));
vi.mock('@/lib/x-intents-store', () => store);
vi.mock('@/lib/x-intents-rules', async (importOriginal) => ({ ...(await importOriginal<object>()), ...rules }));

vi.mock('@/lib/v2-creation-target', () => ({ creationTarget: () => ({
  generation: 'v2.1', address: '0x00000000000000000000000000000000000000f1',
  timing: (closeTime: bigint) => ({ liveness: 86_400n, voidAfter: closeTime + 864_000n, extraParams: { tradingCutoff: 3_600n } }),
}) }));

import { ActionRefused, type Payload } from '@/lib/admin/action-types';
import { QUEUE_HANDLERS } from '@/lib/admin/queue-actions';
import { arcChain } from '@/lib/contracts';
import { activeArcNetwork } from '@/lib/arc-network';

const ID = '11111111-1111-4111-8111-111111111111';
/** What the console does: prepare, a passkey for that payload, then the run. A refusal keeps its status and details. */
async function decide({ decision, ...input }: Payload & { decision: 'approved' | 'rejected' }, id = ID, network: 'testnet' | 'mainnet' = 'testnet') {
  const handler = QUEUE_HANDLERS[decision === 'approved' ? 'intent.approve' : 'intent.reject'];
  try {
    const { payload, summary } = await handler.prepare(network, { id, ...input });
    return { status: 200, payload, summary, body: await handler.run(network, JSON.parse(JSON.stringify(payload)), async () => {}) as unknown as Record<string, unknown> & { reasons: string[]; error: string } };
  } catch (error) {
    if (!(error instanceof ActionRefused)) throw error;
    return { status: error.status, body: { error: error.message, ...error.extra } as Record<string, unknown> & { reasons: string[]; error: string } };
  }
}
const stored = (over: Record<string, unknown> = {}) => ({
  id: ID, chainId: arcChain.id, status: 'draft', grp: 'world', kind: 'event', category: 'POLITICS', symbol: null, threshold: null, watchWord: null, evidence: null, ladderId: null, ladderStep: null, topic: 'Shutdown',
  question: 'Will OPM report offices closed?', rule: 'YES if the OPM page says closed.', ifUnclear: 'NO',
  sourceName: 'OPM', sourceUrl: 'https://www.opm.gov/status', deadline: '2026-12-12', deadlineTime: null, ...over,
});

beforeEach(() => {
  // The stored intent closes 2026-12-12 23:59:59Z: inside the 24 h to 45 day window at this time.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-10T00:00:00Z'));
  store.decideIntent.mockReset();
  store.getIntent.mockReset();
  store.getIntent.mockResolvedValue(stored());
  store.ladderSteps.mockReset();
  store.ladderSteps.mockResolvedValue([]);
  rules.validateWording.mockReset();
  rules.validateWording.mockReturnValue({ ok: true });
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

describe('intent approval and rejection', () => {
  it('refuses a malformed id', async () => {
    expect((await decide({ decision: 'approved' }, 'not-an-id')).status).toBe(400);
    expect(store.decideIntent).not.toHaveBeenCalled();
  });

  it('refuses bad edits', async () => {
    expect((await decide({ decision: 'approved', edits: { question: 'q'.repeat(301) } })).status).toBe(400);
    expect((await decide({ decision: 'approved', edits: { sourceUrl: 'https://x' } })).status).toBe(400);
    expect(store.decideIntent).not.toHaveBeenCalled();
  });

  it('approves with edits on this chain and reports how many rows moved', async () => {
    store.decideIntent.mockResolvedValue(3);
    const res = await decide({ decision: 'approved', edits: { question: ' New Q? ' } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'done', message: expect.stringContaining('Approved 3 intents') });
    expect(store.decideIntent).toHaveBeenCalledWith(arcChain.id, ID, 'approved', { question: 'New Q?' });
  });

  it('re-validates edited wording against the stored row on this network before deciding', async () => {
    store.decideIntent.mockResolvedValue(1);
    await decide({ decision: 'approved', edits: { rule: 'YES if the OPM status page says closed.' } });
    expect(store.getIntent).toHaveBeenCalledWith(arcChain.id, ID);
    expect(rules.validateWording).toHaveBeenCalledWith(
      expect.objectContaining({ question: 'Will OPM report offices closed?', rule: 'YES if the OPM status page says closed.', ifUnclear: 'NO', sourceName: 'OPM' }),
      { network: activeArcNetwork.id },
    );
  });

  it('refuses edited wording that fails validation, with the reasons, and decides nothing', async () => {
    rules.validateWording.mockReturnValue({ ok: false, reasons: ['harm: deaths, injuries, attacks or violence are never a market'] });
    const res = await decide({ decision: 'approved', edits: { question: 'Will the attack kill anyone?' } });
    expect(res.status).toBe(400);
    const body = res.body;
    expect(body.error).toMatch(/wording/i);
    expect(body.reasons).toEqual(['harm: deaths, injuries, attacks or violence are never a market']);
    expect(store.decideIntent).not.toHaveBeenCalled();
  });

  it('answers 409 when an edited intent is not found, without validating or deciding', async () => {
    store.getIntent.mockResolvedValue(null);
    const res = await decide({ decision: 'approved', edits: { question: 'New Q?' } });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('Intent not found, already decided, or older than 12 hours');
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
      const res = await decide({ decision: 'approved', edits });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Price wording cannot be edited; reject it and let the next scan redraft it.');
    }
    expect(store.decideIntent).not.toHaveBeenCalled();
    store.decideIntent.mockResolvedValue(1);
    expect((await decide({ decision: 'approved', edits: { ifUnclear: 'UNDETERMINED' } })).status).toBe(200);
  });

  it('refuses wording edits on a ladder step', async () => {
    store.getIntent.mockResolvedValue(stored({ ladderId: 'lad-1', ladderStep: 1 }));
    const res = await decide({ decision: 'approved', edits: { ifUnclear: 'NO' } });
    expect(res.status).toBe(400);
    expect(store.decideIntent).not.toHaveBeenCalled();
  });

  it('checks no wording for an approval without edits, and a rejection never carries edits', async () => {
    store.decideIntent.mockResolvedValue(1);
    await decide({ decision: 'approved' });
    await decide({ decision: 'rejected', edits: { question: 'Ignored?' } });
    expect(rules.validateWording).not.toHaveBeenCalled();
    expect(store.decideIntent.mock.calls).toEqual([[arcChain.id, ID, 'approved', {}], [arcChain.id, ID, 'rejected']]);
  });

  it('answers 409 when nothing was waiting', async () => {
    store.decideIntent.mockResolvedValue(0);
    expect((await decide({ decision: 'rejected' })).status).toBe(409);
  });

  it('answers 409 with a clear message when an edit duplicates a live question', async () => {
    store.decideIntent.mockRejectedValue(Object.assign(new Error('duplicate key value violates unique constraint "x_intents_live_question_uniq"'), { code: '23505' }));
    const res = await decide({ decision: 'approved', edits: { question: 'Dup?' } });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/already live/);
  });

  it('answers 503 on other store errors without leaking them', async () => {
    store.decideIntent.mockRejectedValue(new Error('connection to secret-host failed'));
    const res = await decide({ decision: 'approved' });
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).not.toContain('secret-host');
  });
});

describe('intent approval: the outcome window is checked again on every approval', () => {
  afterEach(() => vi.useRealTimers());
  it('refuses approving an intent whose outcome is now under 24 hours away, edited or not', async () => {
    vi.stubEnv('X_INTENTS_V2', 'true');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-12T00:00:00Z'));
    store.getIntent.mockResolvedValue(stored({ deadline: '2026-12-12', deadlineTime: null })); // closes 23:59:59Z, under 24 h
    const res = await decide({ decision: 'approved' });
    expect(res.status).toBe(400);
    expect(res.body.reasons).toEqual([expect.stringContaining('at least 24 hours')]);
    expect(store.decideIntent).not.toHaveBeenCalled();
  });

  it('approves when the outcome is inside the window, and rejecting never needs the check', async () => {
    vi.stubEnv('X_INTENTS_V2', 'true');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T00:00:00Z'));
    store.decideIntent.mockResolvedValue(1);
    expect((await decide({ decision: 'approved' })).status).toBe(200);
    store.getIntent.mockResolvedValue(stored({ deadline: '2026-12-01' }));
    expect((await decide({ decision: 'rejected' })).status).toBe(200);
  });

  it('without the switch the 24 hour minimum applies too (a draft can cross it while it waits for review)', async () => {
    vi.setSystemTime(new Date('2026-12-12T00:00:00Z'));
    const res = await decide({ decision: 'approved' });
    expect(res.status).toBe(400);
    expect(res.body.reasons).toEqual(['deadline must be 24 hours to 45 days out']);
    expect(store.decideIntent).not.toHaveBeenCalled();
  });

  it('without the switch a deadline more than 45 days out is refused at approval', async () => {
    store.getIntent.mockResolvedValue(stored({ deadline: '2027-02-01' }));
    expect((await decide({ decision: 'approved' })).status).toBe(400);
  });
});

describe('intent approval: price terms are checked on every approval', () => {
  const price = (question: string) => stored({
    kind: 'price', symbol: 'BTC', threshold: 100_000, deadline: '2026-12-31', deadlineTime: '2026-12-31T00:00:00.000Z',
    question, rule: 'YES if the CoinGecko USD price of BTC is at or above $100,000 at 00:00 UTC on December 31, 2026. NO otherwise.',
    sourceName: 'CoinGecko', sourceUrl: 'https://www.coingecko.com/en/coins/bitcoin',
  });

  it('refuses a stored price draft whose wording contradicts the oracle, even without edits', async () => {
    store.getIntent.mockResolvedValue(price('Will Bitcoin be at or above $100,000 at 09:00 ET on December 31, 2026?'));
    const res = await decide({ decision: 'approved' });
    expect(res.status).toBe(400);
    expect(res.body.reasons.join(' ')).toMatch(/09:00 ET/);
    expect(store.decideIntent).not.toHaveBeenCalled();
  });

  it('approves a price draft whose wording matches the oracle', async () => {
    store.getIntent.mockResolvedValue(price('Will Bitcoin (BTC) be at or above $100,000 at 00:00 UTC on December 31, 2026?'));
    store.decideIntent.mockResolvedValue(1);
    expect((await decide({ decision: 'approved' })).status).toBe(200);
  });
});

describe('intent approval: settlement conflicts by severity (independent audit follow-up)', () => {
  const conflicted = (verdict: string) => stored({
    evidence: { shadow: { sourceCheck: { status: 'done', value: { verdict, reasons: ['published 2026-12-10T12:40:00Z, before trading closes 2026-12-10T13:30:00Z'] } } } },
  });

  it('a confirmed contradiction is refused even with the acknowledgement, saying why, and decides nothing', async () => {
    for (const verdict of ['before_close', 'schedule_mismatch', 'indicator_mismatch', 'reference_period_mismatch']) {
      store.getIntent.mockResolvedValue(conflicted(verdict));
      const res = await decide({ decision: 'approved', acknowledged: true });
      expect(res.status).toBe(409);
      const body = res.body;
      expect(body).toMatchObject({ blocking: true, reasons: [expect.any(String)] });
      expect(body.needsAcknowledgement).toBeUndefined();
    }
    expect(store.decideIntent).not.toHaveBeenCalled();
  });

  it('a blocked draft can still be rejected', async () => {
    store.getIntent.mockResolvedValue(conflicted('before_close'));
    store.decideIntent.mockResolvedValue(1);
    expect((await decide({ decision: 'rejected' })).status).toBe(200);
  });

  it('uncertain or incomplete evidence needs the acknowledgement, then approves', async () => {
    store.decideIntent.mockResolvedValue(1);
    for (const verdict of ['partial', 'cannot_tell', 'not_found']) {
      store.getIntent.mockResolvedValue(conflicted(verdict));
      const res = await decide({ decision: 'approved' });
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ needsAcknowledgement: true });
      expect((await decide({ decision: 'approved', acknowledged: true })).status).toBe(200);
    }
  });

  it('a confirmed check needs nothing', async () => {
    store.decideIntent.mockResolvedValue(1);
    store.getIntent.mockResolvedValue(conflicted('confirmed'));
    expect((await decide({ decision: 'approved' })).status).toBe(200);
  });

  it('an edit that makes the question and rule disagree is blocked', async () => {
    store.getIntent.mockResolvedValue(stored({ question: 'Will US unemployment be at or above 4.5% in November 2026?', rule: 'YES if the rate is at or above 4.5%. NO otherwise.' }));
    store.decideIntent.mockResolvedValue(1);
    const res = await decide({ decision: 'approved', acknowledged: true, edits: { rule: 'YES if the rate is above 4.6%. NO otherwise.' } });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ blocking: true, reasons: expect.arrayContaining([expect.stringMatching(/contradictory threshold/)]) });
    expect(store.decideIntent).not.toHaveBeenCalled();
  });
});

describe('intent approval: every ladder step is reviewed', () => {
  it('reads every step of the ladder and blocks when a later step contradicts its settlement terms, acknowledged or not', async () => {
    store.getIntent.mockResolvedValue(stored({ ladderId: 'lad-9', ladderStep: 1 }));
    store.ladderSteps.mockResolvedValue([
      stored({ ladderId: 'lad-9', ladderStep: 1 }),
      stored({ id: '22222222-2222-4222-8222-222222222222', ladderId: 'lad-9', ladderStep: 2,
        evidence: { quality: { hardRejections: ['settlement: the source reports another period'] } } }),
    ]);
    store.decideIntent.mockResolvedValue(2);
    const res = await decide({ decision: 'approved' });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ blocking: true, reasons: [expect.stringMatching(/^step 2: settlement terms contradict the oracle/)] });
    expect(store.ladderSteps).toHaveBeenCalledWith(arcChain.id, 'lad-9');
    expect((await decide({ decision: 'approved', acknowledged: true })).status).toBe(409);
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
    const res = await decide({ decision: 'approved' });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ needsAcknowledgement: true, reasons: [expect.stringMatching(/^step 2: uncertain/)] });
    expect((await decide({ decision: 'approved', acknowledged: true })).status).toBe(200);
  });
});

describe('intent approval: what the passkey signs', () => {
  beforeEach(() => store.decideIntent.mockResolvedValue(1));

  it('names the market, its terms hash and the seed liquidity', async () => {
    const res = await decide({ decision: 'approved' });
    expect(res.payload).toMatchObject({ id: ID, unit: ID, seedUnits: expect.stringMatching(/^\d+$/), markets: [{ intentId: ID, termsHash: expect.stringMatching(/^0x[0-9a-f]{64}$/) }] });
    expect(Object.fromEntries(res.summary!)).toMatchObject({ Question: 'Will OPM report offices closed?', 'Seed liquidity': 'None. Nobody can trade until you add seed on the market page' });
  });

  it('refuses at run time when the wording or the seed setting changed after the confirmation', async () => {
    const { payload } = await QUEUE_HANDLERS['intent.approve'].prepare('testnet', { id: ID });
    store.getIntent.mockResolvedValue(stored({ rule: 'YES if any page says closed.' }));
    await expect(QUEUE_HANDLERS['intent.approve'].run('testnet', payload, async () => {})).rejects.toThrow(/changed since you confirmed/);
    store.getIntent.mockResolvedValue(stored());
    await expect(QUEUE_HANDLERS['intent.approve'].run('testnet', { ...payload, seedUnits: '1' }, async () => {})).rejects.toThrow(/changed since you confirmed/);
    expect(store.decideIntent).not.toHaveBeenCalled();
  });

  // The mainnet wait, with its own rules and a real creation, is covered in mainnet-launch.test.ts.
  it('what was signed still matches after a 10 minute wait', async () => {
    const { payload } = await QUEUE_HANDLERS['intent.approve'].prepare('testnet', { id: ID });
    vi.setSystemTime(new Date(Date.now() + 11 * 60_000));
    // What the scan and research jobs may write to a waiting draft in the meantime. None of it is part of the terms.
    store.getIntent.mockResolvedValue(stored({
      heat: 91, peakHeat: 91, heatFlags: ['coordinated'], activityState: 'stale', counterCase: 'It may stay open.',
      evidence: { research: { state: 'claimed', claims: 1 } },
    }));
    await expect(QUEUE_HANDLERS['intent.approve'].run('testnet', payload, async () => {})).resolves.toMatchObject({ status: 'done' });
  });

  it('on mainnet a warning cannot be acknowledged, and word-watch markets are refused', async () => {
    store.getIntent.mockResolvedValue(stored({ evidence: { shadow: { sourceCheck: { status: 'done', value: { verdict: 'not_found', reasons: ['no page'] } } } } }));
    expect(await decide({ decision: 'approved', acknowledged: true }, ID, 'mainnet')).toMatchObject({ status: 409, body: { blocking: true } });
    store.getIntent.mockResolvedValue(stored({ kind: 'word_watch', watchWord: 'closed' }));
    expect(await decide({ decision: 'approved' }, ID, 'mainnet')).toMatchObject({ status: 409, body: { reasons: expect.arrayContaining([expect.stringMatching(/word-watch/)]) } });
    expect(store.decideIntent).not.toHaveBeenCalled();
  });

  it('a decided intent is refused, and a ladder is one target', async () => {
    store.getIntent.mockResolvedValue(stored({ status: 'approved' }));
    expect((await decide({ decision: 'approved' })).status).toBe(409);
    expect((await decide({ decision: 'rejected' })).status).toBe(409);
    expect(QUEUE_HANDLERS['intent.approve'].target({ unit: 'lad-9' })).toBe(QUEUE_HANDLERS['intent.reject'].target({ unit: 'lad-9' }));
  });
});
