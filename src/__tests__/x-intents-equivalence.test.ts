import { describe, expect, it } from 'vitest';
import liveScan from './fixtures/xai/x-intents-scan-v2-markets-2026-12-05.json';
import oldScan from './fixtures/xai/x-intents-scan-2026-12-05.json';
import { parseScan } from '@/lib/x-intents-scan';
import { compareOutcomes, findEquivalent, priceTwinKey, venueEquivalence, type Comparable } from '@/lib/x-intents-equivalence';
import { scoreQuality } from '@/lib/x-intents-quality';
import { scoreHeat } from '@/lib/x-intents-rules';
import type { IntentGroup, RawIntentCandidate } from '@/lib/x-intents-types';

const NOW = new Date('2026-12-05T16:00:00Z');
const env = {};
const recorded: RawIntentCandidate[] = [
  ...parseScan('markets', liveScan.text).candidates,
  ...(['markets', 'geopolitics', 'trending'] as const).flatMap((g) =>
    parseScan(g as IntentGroup, (oldScan as unknown as Record<string, { text: string }>)[g].text).candidates),
];
const find = (re: RegExp) => {
  const c = recorded.filter((x) => re.test(x.question));
  if (c.length !== 1) throw new Error(`expected one recorded draft for ${re}, found ${c.length}`);
  return c[0];
};
const rel = (a: Comparable, b: Comparable) => compareOutcomes(a, b, env).relation;

const price: Comparable = {
  kind: 'price', question: 'Will Bitcoin be at or above $100,000 at 12:00 UTC on December 20, 2026?',
  rule: 'YES if the CoinGecko BTC/USD price is at or above $100,000 at 12:00 UTC on December 20, 2026. NO otherwise.',
  deadline: '2026-12-20', deadlineTime: '2026-12-20T12:00:00Z', sourceUrl: 'https://www.coingecko.com/en/coins/bitcoin', symbol: 'BTC', threshold: 100_000,
};

describe('compareOutcomes: structural keys decide "equivalent"; word overlap is at most "related"', () => {
  it('price: same symbol, threshold and time is equivalent; another threshold is a ladder step; another time is related', () => {
    expect(rel(price, { ...price, question: 'BTC at or above $100K at noon UTC Dec 20?', symbol: 'btc' })).toBe('equivalent');
    expect(rel(price, { ...price, threshold: 110_000 })).toBe('distinct');
    expect(rel(price, { ...price, deadlineTime: '2026-12-27T12:00:00Z', deadline: '2026-12-27' })).toBe('related');
    expect(rel(price, { ...price, symbol: 'ETH' })).toBe('distinct');
  });

  it('Word Watch: same document and date with the same word is equivalent, another word is distinct', () => {
    const ww: Comparable = {
      kind: 'word_watch', question: 'Will the December 16, 2026 FOMC statement include the word "patient"?', rule: 'YES if it does.',
      deadline: '2026-12-16', deadlineTime: '2026-12-16T19:00:00Z', sourceUrl: 'https://www.federalreserve.gov/newsevents/pressreleases.htm', watchWord: 'patient',
    };
    expect(rel(ww, { ...ww, question: 'Will "Patient" appear in the Fed statement on Dec 16?', watchWord: 'Patient' })).toBe('equivalent');
    expect(rel(ww, { ...ww, watchWord: 'tariff' })).toBe('distinct');
  });

  it('the same NVIDIA 10-Q filing drafted by two scans in different words is a likely duplicate, flagged not blocked (recorded)', () => {
    const r = compareOutcomes(find(/NVIDIA file its October 25/), find(/NVIDIA.s Form 10-Q for the quarter/), env);
    expect(r).toMatchObject({ relation: 'related', reasons: [expect.stringMatching(/^likely duplicate/)] });
  });

  it('an event reworded only in form (date style, "on" or "by", aliases) is equivalent', () => {
    const fomc = find(/FOMC raise the federal funds target range/);
    expect(rel(fomc, { ...fomc, question: 'Will the Fed raise the federal funds target range by Dec 9, 2026?' })).toBe('equivalent');
  });

  it('different outcomes on the same site and day are never equivalent', () => {
    const sep = find(/SEP median funds rate/);
    expect(rel(sep, { ...sep, question: sep.question.replace('for 2027', 'for 2028') })).not.toBe('equivalent');
    const nv = find(/NVIDIA file its October 25/);
    expect(rel(nv, { ...nv, question: nv.question.replace('October 25, 2026', 'July 26, 2026') })).not.toBe('equivalent');
    const cpi = find(/all-items CPI rise month to month/);
    expect(rel(cpi, { ...cpi, question: cpi.question.replace('all-items', 'core') })).not.toBe('equivalent');
    expect(rel(cpi, { ...cpi, question: cpi.question.replace('month to month', 'year over year') })).not.toBe('equivalent');
  });

  it('the FOMC rate decision and the Fed SEP projection on the same site and day are not equivalent (recorded)', () => {
    expect(rel(find(/FOMC raise the federal funds target range/), find(/SEP median funds rate/))).not.toBe('equivalent');
  });

  it('a raise "by 25 basis points" and any raise are related, not equivalent (recorded)', () => {
    expect(rel(find(/FOMC raise the federal funds target range/), find(/Federal Reserve raise .* by 25 basis points/))).toBe('related');
  });

  it('a place or name in only one question keeps two drafts apart', () => {
    const nv = find(/Robotaxi service .* in Nevada/);
    expect(rel(nv, { ...nv, question: nv.question.replace('Nevada', 'Texas') })).not.toBe('equivalent');
  });

  it('a different direction, number or close date is never equivalent', () => {
    const fomc = find(/FOMC raise the federal funds target range/);
    expect(rel(fomc, { ...fomc, question: fomc.question.replace('raise', 'cut') })).not.toBe('equivalent');
    expect(rel(fomc, { ...fomc, deadline: '2027-01-27' })).not.toBe('equivalent');
    const sep = find(/SEP median funds rate/);
    expect(rel(sep, { ...sep, question: sep.question.replace('4.4', '4.6') })).not.toBe('equivalent');
  });

  it('finds no equivalent among the recorded drafts (the one real duplicate pair is worded differently)', () => {
    const pairs: string[] = [];
    recorded.forEach((a, i) => recorded.slice(i + 1).forEach((b) => {
      if (rel(a, b) === 'equivalent') pairs.push(`${a.question} == ${b.question}`);
    }));
    expect(pairs).toEqual([]);
  });
});

describe('findEquivalent: which existing intents block and which only flag', () => {
  const at = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
  const twin = { ...price, question: 'Will BTC be at or above $100,000 at 12:00 UTC on Dec 20, 2026?' };
  const opts = { now: NOW, env, rejectedWindowDays: 14 };

  it('blocks against a draft, approved or published intent, a recent rejection, and an earlier draft in this run', () => {
    for (const status of ['draft', 'approved', 'published', 'batch'] as const) {
      expect(findEquivalent(price, [{ ...twin, id: 'x', status }], opts)).toMatchObject({ relation: 'equivalent', blocking: true, match: { id: 'x', status } });
    }
    expect(findEquivalent(price, [{ ...twin, id: 'r', status: 'rejected', decidedAt: at(3) }], opts)).toMatchObject({ blocking: true });
  });

  it('only flags an old rejection, an expired or failed intent', () => {
    expect(findEquivalent(price, [{ ...twin, id: 'r', status: 'rejected', decidedAt: at(40) }], opts)).toMatchObject({ relation: 'equivalent', blocking: false });
    expect(findEquivalent(price, [{ ...twin, id: 'e', status: 'expired' }], opts)).toMatchObject({ blocking: false });
    expect(findEquivalent(price, [{ ...twin, id: 'f', status: 'failed' }], opts)).toMatchObject({ blocking: false });
  });

  it('prefers a blocking match, then an equivalent one, then a related one; nothing found is distinct', () => {
    const related = { ...price, id: 'rel', status: 'published' as const, deadlineTime: '2026-12-27T12:00:00Z', deadline: '2026-12-27' };
    const r = findEquivalent(price, [related, { ...twin, id: 'old', status: 'expired' }, { ...twin, id: 'live', status: 'published' }], opts);
    expect(r.match?.id).toBe('live');
    expect(findEquivalent(price, [related], opts)).toMatchObject({ relation: 'related', blocking: false, match: { id: 'rel' } });
    expect(findEquivalent(price, [], opts)).toEqual({ relation: 'distinct', blocking: false, match: null, reasons: [] });
  });
});

describe('the score records it (shadow only)', () => {
  it('a blocking equivalent is a hard rejection; a flag is a reason only', () => {
    const c = find(/NVIDIA file its October 25/);
    const base = { candidate: c, heat: scoreHeat(c.heatInputs), venue: null, venueSearchComplete: true, now: NOW, env };
    const twin = { ...c, question: c.question.replace('by December 9, 2026', 'by Dec 9, 2026') };
    const blocking = findEquivalent(c, [{ ...twin, id: 'p1', status: 'published' }], { now: NOW, env });
    const r = scoreQuality({ ...base, equivalence: blocking });
    expect(r.version).toBe('x-intents-quality-6');
    expect(r.hardRejections.join(' ')).toMatch(/equivalent to published intent p1/);
    expect(r.equivalence).toMatchObject({ relation: 'equivalent', blocking: true });
    const flag = findEquivalent(c, [{ ...twin, id: 'e1', status: 'expired' }], { now: NOW, env });
    expect(scoreQuality({ ...base, equivalence: flag }).hardRejections.join(' ')).not.toMatch(/equivalent/);
  });
});

describe('priceTwinKey: the live price duplicate rule', () => {
  it('is the coin, threshold and exact time; anything missing or not a price has no key', () => {
    expect(priceTwinKey(price)).toBe(priceTwinKey({ ...price, symbol: 'btc', deadline: '2026-12-20' }));
    expect(priceTwinKey(price)).not.toBe(priceTwinKey({ ...price, threshold: 110_000 }));
    expect(priceTwinKey(price)).not.toBe(priceTwinKey({ ...price, deadlineTime: '2026-12-20T13:00:00Z' }));
    expect(priceTwinKey({ ...price, symbol: null })).toBeNull();
    expect(priceTwinKey({ ...price, threshold: null })).toBeNull();
    expect(priceTwinKey({ ...price, deadlineTime: null })).toBeNull();
    expect(priceTwinKey({ ...price, kind: 'event' })).toBeNull();
  });
});

describe('venueEquivalence: an equivalent venue market is told apart from a related one (spec 7.2, 3.5)', () => {
  const fed = { kind: 'event' as const, question: 'Will the Federal Reserve cut rates by 25 bps at its December 9, 2026 meeting?', deadline: '2026-12-09', deadlineTime: '2026-12-09T19:00:00Z' };
  const venue = (title: string, closesAt: string | null = '2026-12-09T19:00:00Z') => ({ venue: 'kalshi' as const, url: 'https://kalshi.com/x', title, yesPrice: 0.4, closesAt });

  it('equivalent by title: same numbers, direction and close day (rules not compared, and it says so)', () => {
    const r = venueEquivalence(fed, venue('Will the Fed cut rates by 25bps at the December 2026 meeting?'));
    expect(r.relation).toBe('equivalent');
    expect(r.reasons.join(' ')).toMatch(/title only/);
  });

  it('related: another size of move, another direction, or another close day', () => {
    expect(venueEquivalence(fed, venue('Will the Fed cut rates by 50bps at the December 2026 meeting?')).relation).toBe('related');
    expect(venueEquivalence(fed, venue('Will the Fed hike rates by 25bps at the December 2026 meeting?')).relation).toBe('related');
    expect(venueEquivalence(fed, venue('Will the Fed cut rates by 25bps at the December 2026 meeting?', '2026-12-16T19:00:00Z')).relation).toBe('related');
  });

  it('related when the venue close time is unknown: equivalence cannot be shown', () => {
    expect(venueEquivalence(fed, venue('Will the Fed cut rates by 25bps at the December 2026 meeting?', null)).relation).toBe('related');
  });
});
