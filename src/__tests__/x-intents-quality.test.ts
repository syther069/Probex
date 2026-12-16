import { describe, expect, it } from 'vitest';
import legacyScan from './fixtures/xai/x-intents-scan-2026-12-05.json';
import liveScan from './fixtures/xai/x-intents-scan-v2-markets-2026-12-05.json';
import { parseScan } from '@/lib/x-intents-scan';
import {
  horizonFor, qualityBand, QUALITY_SCORE_VERSION, questionLengthBand, scoreQuality, venueRelation, type QualityInput,
} from '@/lib/x-intents-quality';
import { titleRuleProblems } from '@/lib/x-intents-rules';
import { parseDebate, type DebateExtraction } from '@/lib/x-intents-debate';
import debateFixtures from './fixtures/xai/x-intents-debate-handwritten.json';
import { scoreHeat } from '@/lib/x-intents-rules';
import type { RawIntentCandidate } from '@/lib/x-intents-types';

const NOW = new Date('2026-12-05T16:00:00Z');
const DAY = 86_400_000;

const base = (over: Partial<RawIntentCandidate> = {}): RawIntentCandidate => ({
  group: 'markets', topic: 'Fed December decision', whyTrending: 'w',
  question: 'Will the Fed raise rates at its December 16, 2026 meeting?', kind: 'event',
  deadline: '2026-12-16', deadlineTime: '2026-12-16T19:00:00Z', releaseTime: '2026-12-16T19:00:00Z',
  rule: 'YES if the FOMC statement on December 16, 2026 raises the federal funds target range. NO otherwise.', ifUnclear: 'UNDETERMINED',
  sourceName: 'Federal Reserve', sourceUrl: 'https://www.federalreserve.gov/monetarypolicy.htm', xLean: 0.3, xLeanState: 'available',
  heatInputs: { approxPosts: 20000, uniqueAuthors: 60, sampleSize: 80, top10AuthorShare: 0.2, newAccountShare: 0, sustained: true },
  yesArguments: ['sticky inflation', 'strong jobs report'], noArguments: ['cooling wages', 'Fed guidance'],
  symbol: null, threshold: null, watchWord: null, citations: [{ url: 'https://x.com/a/status/1', title: null, kind: 'x' }],
  ...over,
});
const input = (c: RawIntentCandidate, over: Partial<QualityInput> = {}): QualityInput =>
  ({ candidate: c, heat: scoreHeat(c.heatInputs), venue: null, venueSearchComplete: true, now: NOW, ...over });
const part = (r: ReturnType<typeof scoreQuality>, key: string) => r.components.find((x) => x.key === key)!;

describe('titleRuleProblems (spec 5.4): the title and the rule must say the same thing', () => {
  it('passes matching wording', () => {
    expect(titleRuleProblems(base().question, base().rule)).toEqual([]);
    expect(titleRuleProblems('Will Bitcoin be at or above $100,000 on March 31, 2027 at 12:00 UTC?',
      'YES if the BTC/USD price is at or above $100,000 at 12:00 UTC on March 31, 2027. NO if it is below $100,000.')).toEqual([]);
  });

  it('accepts the wordings real Grok rules use (recorded scans, 2026-12-05)', () => {
    expect(titleRuleProblems('Will NVDA be at or above $140 at the December 11, 2026 Nasdaq close?',
      'YES if the official Nasdaq closing price for NVDA for the December 11, 2026 regular session is greater than or equal to 140.00 USD. NO if that official close is below 140.')).toEqual([]);
    expect(titleRuleProblems('Will the FOMC raise the federal funds target range on December 9, 2026?',
      'YES if the FOMC statement for the December 8-9, 2026 meeting sets a target range whose lower bound is greater than the lower bound in effect before the meeting.')).toEqual([]);
  });

  it('catches "above" against "at least", either way round', () => {
    expect(titleRuleProblems('Will US CPI rise above 0.2% in November?', 'YES if the BLS reports CPI rose at least 0.2% month over month.'))
      .toEqual(['the question says "above" but the rule says "at or above"']);
    expect(titleRuleProblems('Will US CPI rise at least 0.2% in November?', 'YES if the BLS reports CPI rose more than 0.2%.'))
      .toEqual(['the question says "at or above" but the rule says "above"']);
  });

  it('catches reaching a price against closing at it', () => {
    expect(titleRuleProblems('Will Bitcoin reach $120,000 by March 31?', 'YES if BTC closes at or above $120,000 on March 31.'))
      .toContain('the question says the level is reached at any time but the rule checks the close');
    expect(titleRuleProblems('Will Bitcoin close above $120,000 on March 31?', 'YES if BTC trades above $120,000 at any time before March 31.'))
      .toContain('the question asks about the close but the rule counts any time the level is reached');
  });

  it('reads "or lower" and "lower than" as comparisons, not a cut', () => {
    expect(titleRuleProblems('Will Tesla list the Cybertruck order fee at $250 or lower by January 5, 2027?',
      'YES if tesla.com shows a Cybertruck order fee of $250 or less on January 5, 2027.')).toEqual([]);
    expect(titleRuleProblems('Will the Fed cut rates in December?', 'YES if the new target range is lower than the old one.')).toEqual([]);
  });

  it('accepts other words for the same move in the rule (increase vs rose, cut vs fell)', () => {
    expect(titleRuleProblems('Will US CPI increase month over month in November 2026?', 'YES if the BLS reports the all-items CPI rose from October to November 2026.')).toEqual([]);
    expect(titleRuleProblems('Will the ECB cut its deposit rate in December 2026?', 'YES if the deposit facility rate after the December 2026 meeting is below the rate before it.')).toEqual([]);
    expect(titleRuleProblems('Will Japan win the final?', 'YES if Japan won the final as listed by FIFA.')).toEqual([]);
  });

  it('catches raise against set, announce against release, win against qualify', () => {
    expect(titleRuleProblems('Will the Fed raise rates in December?', 'YES if the Fed sets the target range at 4.50% to 4.75% in December.'))
      .toContain('the question says "raise" but the rule does not');
    expect(titleRuleProblems('Will Apple announce a foldable iPhone by June 30?', 'YES if Apple releases a foldable iPhone to the public by June 30.'))
      .toContain('the question says "announce" but the rule needs a release');
    expect(titleRuleProblems('Will Japan qualify for the final?', 'YES if Japan wins the tournament.'))
      .toContain('the question says "qualify" but the rule needs a win');
  });

  it('needs every threshold in the question to appear in the rule (dates and years are not thresholds)', () => {
    expect(titleRuleProblems('Will the game reach 1 million concurrent Steam players in 2027?', 'YES if SteamDB shows a peak above 900,000 players in 2027.'))
      .toContain('the question names 1000000 but the rule does not');
    expect(titleRuleProblems('Will Bitcoin be at or above $100K on March 31?', 'YES if BTC is at or above $100,000 at 00:00 UTC on 2027-03-31.')).toEqual([]);
  });
});

describe('questionLengthBand (spec 5.2)', () => {
  it('bands by length', () => {
    expect(questionLengthBand('x'.repeat(60))).toBe('preferred');
    expect(questionLengthBand('x'.repeat(90))).toBe('acceptable');
    expect(questionLengthBand('x'.repeat(110))).toBe('review');
    expect(questionLengthBand('x'.repeat(130))).toBe('rewrite');
    expect(questionLengthBand('x'.repeat(20))).toBe('preferred');
  });
});

describe('horizonFor (spec 6)', () => {
  it('puts the deadline in one of four horizons, or none', () => {
    const at = (days: number) => horizonFor(NOW.getTime() + days * DAY, NOW.getTime());
    expect([at(0.5), at(1), at(7), at(7.5), at(30), at(31), at(90), at(91), at(364), at(366)])
      .toEqual([null, 'short', 'short', 'medium', 'medium', 'long', 'long', 'extended', 'extended', null]);
  });
});

describe('venueRelation (spec 7.2)', () => {
  it('never claims equivalence from a keyword match, and keeps an incomplete search unknown', () => {
    const m = { venue: 'polymarket' as const, url: 'https://polymarket.com/x', title: 'Fed hike?', yesPrice: 0.3 };
    expect(venueRelation(m, true)).toBe('related');
    expect(venueRelation(m, false)).toBe('related');
    expect(venueRelation(null, true)).toBe('none');
    expect(venueRelation(null, false)).toBe('incomplete');
  });

  it('equivalent only when the title names the same numbers, direction and close day (v6); scored apart from related', () => {
    const c = base({ question: 'Will the Federal Reserve cut rates by 25 bps at its December 9, 2026 meeting?', deadline: '2026-12-09', deadlineTime: '2026-12-09T19:00:00Z' });
    const same = { venue: 'kalshi' as const, url: 'https://kalshi.com/x', title: 'Will the Fed cut rates by 25bps at the December 2026 meeting?', yesPrice: 0.4, closesAt: '2026-12-09T19:00:00Z' };
    const near = { ...same, title: 'Will the Fed cut rates by 50bps at the December 2026 meeting?' };
    expect(venueRelation(same, true, c)).toBe('equivalent');
    expect(venueRelation(near, true, c)).toBe('related');
    const eq = scoreQuality(input(c, { venue: same }));
    const rel = scoreQuality(input(c, { venue: near }));
    expect(eq.venueRelation).toBe('equivalent');
    const part = (r: typeof eq, key: string) => r.components.find((x) => x.key === key)!;
    expect(part(eq, 'originality').points).toBe(0);
    expect(part(rel, 'originality').points).toBe(1);
    // No volume or liquidity was read for this match: both stay unknown, with Probex interest and history (v8).
    expect(part(eq, 'demand')).toMatchObject({ points: 0, unknown: 15 });
    expect(part(eq, 'demand').reasons.join(' ')).toMatch(/equivalent market .*title.*24-hour volume unknown.*liquidity unknown.*Probex interest and past performance are not measured/);
  });
});

describe('scoreQuality (spec 8): 100 points, unknown never counted as low', () => {
  it('scores each component with its basis and keeps the unmeasured parts as unknown', () => {
    const r = scoreQuality(input(base()));
    expect(r.version).toBe(QUALITY_SCORE_VERSION);
    expect(r.components.map((c) => [c.key, c.max])).toEqual([
      ['disagreement', 20], ['momentum', 15], ['demand', 15], ['clarity', 15], ['settlement', 15], ['sustained', 10], ['originality', 5], ['upcoming', 5],
    ]);
    // 2+2 scan arguments (one speaker a side verified at most) and a 30/70 split read by the model: never full marks.
    expect(part(r, 'disagreement')).toMatchObject({ points: 11, unknown: 9, basis: 'estimated' });
    expect(part(r, 'momentum')).toMatchObject({ points: 0, unknown: 15, basis: 'missing' });
    expect(part(r, 'clarity')).toMatchObject({ points: 15, unknown: 0, basis: 'measured' });
    expect(part(r, 'settlement')).toMatchObject({ points: 10, unknown: 4, basis: 'measured' }); // source unchecked; no late-publication policy
    expect(part(r, 'originality')).toMatchObject({ points: 5, unknown: 0 }); // complete search, no match
    expect(part(r, 'upcoming')).toMatchObject({ points: 5, unknown: 0 }); // scheduled release before the deadline
    for (const c of r.components) expect(c.points + c.unknown).toBeLessThanOrEqual(c.max);
    expect(r.upper - r.lower).toBe(r.components.reduce((s, c) => s + c.unknown, 0));
    expect(r.horizon).toBe('medium');
  });

  it('decides only when the unknown part cannot change the band', () => {
    expect(qualityBand(92)).toBe('priority');
    expect(qualityBand(85)).toBe('eligible');
    expect(qualityBand(75)).toBe('watchlist');
    expect(qualityBand(65)).toBe('improve');
    expect(qualityBand(59)).toBe('reject');
    const r = scoreQuality(input(base()));
    expect(r.decision).toBe(qualityBand(r.lower) === qualityBand(r.upper) ? qualityBand(r.lower) : 'incomplete');
    expect(r.decision).toBe('incomplete'); // momentum is not measured yet, so 'eligible' cannot be claimed
  });

  it('an incomplete venue search earns no originality and no demand points', () => {
    const r = scoreQuality(input(base(), { venueSearchComplete: false }));
    expect(part(r, 'originality')).toMatchObject({ points: 0, unknown: 5 });
    expect(part(r, 'demand')).toMatchObject({ points: 0, unknown: 15 });
  });

  it('missing arguments and an untrusted lean are unknown, while reported empty arguments score 0', () => {
    const missing = scoreQuality(input(base({ yesArguments: undefined, noArguments: undefined, xLean: null, xLeanState: 'unknown' })));
    expect(part(missing, 'disagreement')).toMatchObject({ points: 0, unknown: 20, basis: 'missing' });
    const oneSided = scoreQuality(input(base({ yesArguments: ['a', 'b', 'c'], noArguments: [], xLean: 0.97 })));
    expect(part(oneSided, 'disagreement')).toMatchObject({ points: 3, unknown: 3 });
  });

  it('arguments Grok left out count as unknown after parsing, not as zero', () => {
    const text = JSON.stringify({ candidates: [{
      group: 'markets', topic: 'Fed', whyTrending: 'w', question: base().question, kind: 'event', deadline: base().deadline,
      deadlineTime: base().deadlineTime, releaseTime: base().releaseTime, rule: base().rule, ifUnclear: 'UNDETERMINED',
      sourceName: 'Federal Reserve', sourceUrl: base().sourceUrl, xLean: null, heatInputs: base().heatInputs, citations: [],
    }] });
    const [parsed] = parseScan('markets', text).candidates;
    expect(parsed).toBeDefined();
    expect(part(scoreQuality(input(parsed)), 'disagreement')).toMatchObject({ points: 0, unknown: 20, basis: 'missing' });
  });

  it('gives date points only for a real date or scheduled event, not for words like "market" or "decide"', () => {
    const plain = scoreQuality(input(base({ question: 'Will the market approve the decision by Tesla?' })));
    expect(part(plain, 'clarity').reasons).toContain('the question names no date or scheduled event');
    for (const q of ['Will BTC be at or above $100,000 on March 31, 2027?', 'Will CPI rise on 2026-12-10?', 'Will the Fed raise rates at its December meeting?']) {
      expect(part(scoreQuality(input(base({ question: q }))), 'clarity').reasons).not.toContain('the question names no date or scheduled event');
    }
  });

  it('rejects on a hard rule whatever the score (spec 8.4)', () => {
    const r = scoreQuality(input(base({ question: 'Will the Fed raise rates in December?', rule: 'YES if the Fed sets the target range at 4.50% to 4.75%.' })));
    expect(r.decision).toBe('reject');
    expect(r.hardRejections).toContain('the question says "raise" but the rule does not');
    const late = scoreQuality(input(base({ deadline: '2028-01-01', deadlineTime: null, releaseTime: null })));
    expect(late.hardRejections).toContain('outcome horizon is outside 24 hours to under one year');
  });

  it('a coordinated or thin sample gives no sustained-activity points it cannot back', () => {
    const coordinated = scoreQuality(input(base({ heatInputs: { ...base().heatInputs, top10AuthorShare: 0.9 } })));
    expect(part(coordinated, 'sustained').points).toBe(0);
    const thin = scoreQuality(input(base({ heatInputs: { ...base().heatInputs, sampleSize: 10, uniqueAuthors: 8 } })));
    expect(part(thin, 'sustained')).toMatchObject({ points: 6, unknown: 4 });
  });

  it('scores every candidate in the recorded scans without throwing', () => {
    const texts = [liveScan.text, legacyScan.markets.text, legacyScan.geopolitics.text, legacyScan.trending.text];
    const scans = texts.map((t) => parseScan('markets', t));
    const all = scans.flatMap((s) => s.candidates);
    expect(all.length).toBeGreaterThan(0);
    for (const c of all) {
      const r = scoreQuality(input(c, { now: new Date(`${c.deadline}T00:00:00Z`).getTime() - 5 * DAY > 0 ? new Date(Date.parse(`${c.deadline}T00:00:00Z`) - 5 * DAY) : NOW }));
      expect(r.lower).toBeGreaterThanOrEqual(0);
      expect(r.upper).toBeLessThanOrEqual(100);
      // Every recorded real candidate with a rule is consistent (the 2026-12-05 legacy format carries no rule text).
      if (c.rule.trim()) expect(titleRuleProblems(c.question, c.rule)).toEqual([]);
    }
  });
});

describe('scoreQuality with a debate extraction (hand-written replies)', () => {
  const debate = (obj: unknown): DebateExtraction => {
    const r = parseDebate(JSON.stringify(obj), debateFixtures.apiCitations);
    if (!('debate' in r)) throw new Error(r.error);
    return r.debate;
  };

  it('takes disagreement from the debate: grounded arguments and the author split', () => {
    const r = scoreQuality(input(base({ yesArguments: [], noArguments: [] }), { debate: debate(debateFixtures.good) }));
    expect(r.version).toBe('x-intents-quality-8');
    // Two distinct authors a side, but named only in the reply (the API citations carry no author): unverified.
    expect(part(r, 'disagreement')).toMatchObject({ points: 11, unknown: 9, basis: 'estimated' });
    expect(part(r, 'disagreement').reasons.join(' ')).toMatch(/debate/);
  });

  it('counts only grounded debate arguments, whatever the scan said', () => {
    const ungrounded = { ...debateFixtures.good, noArguments: [{ text: 'a', postUrl: 'https://x.com/q/status/7777' }] };
    const r = scoreQuality(input(base(), { debate: debate(ungrounded) }));
    expect(part(r, 'disagreement')).toMatchObject({ points: 3 + 0 + 5, unknown: 3 + 0 + 3 });
  });

  it('falls back to the scan for each debate part that was not reported', () => {
    const withScan = scoreQuality(input(base(), { debate: debate(debateFixtures.missing) }));
    expect(part(withScan, 'disagreement')).toMatchObject({ points: 11, unknown: 9 });
    expect(part(withScan, 'disagreement').reasons.join(' ')).toMatch(/scan/);
  });

  it('author independence (pre-live audit 1.4): verified distinct authors earn the second speaker, the model-read split never full marks', () => {
    const cited = [1001, 1002, 1003, 1004].map((n, i) => ({ url: `https://x.com/${['econA', 'econB', 'econC', 'econD'][i]}/status/${n}` }));
    const r = parseDebate(JSON.stringify(debateFixtures.good), cited);
    if (!('debate' in r)) throw new Error(r.error);
    const verified = part(scoreQuality(input(base(), { debate: r.debate })), 'disagreement');
    expect(verified).toMatchObject({ points: 12 + 5, unknown: 3 });
    expect(verified.points).toBeLessThan(20);
    // The same author twice is one speaker, however many posts.
    const one = { ...debateFixtures.good, yesArguments: [
      { text: 'a', postUrl: 'https://x.com/econA/status/1001' }, { text: 'b', postUrl: 'https://x.com/econA/status/1002' },
    ] };
    const same = parseDebate(JSON.stringify(one), [{ url: 'https://x.com/econA/status/1001' }, { url: 'https://x.com/econA/status/1002' }, ...cited.slice(2)]);
    if (!('debate' in same)) throw new Error(same.error);
    expect(part(scoreQuality(input(base(), { debate: same.debate })), 'disagreement')).toMatchObject({ points: 3 + 6 + 5, unknown: 3 });
  });

  it('keeps parts unknown when neither the debate nor the scan reported them', () => {
    const r = scoreQuality(input(base({ releaseTime: null, yesArguments: [], noArguments: [], xLean: null, xLeanState: 'unknown' }), { debate: debate(debateFixtures.missing) }));
    expect(part(r, 'disagreement')).toMatchObject({ points: 0, unknown: 20, basis: 'missing' });
    expect(part(r, 'upcoming')).toMatchObject({ points: 0, unknown: 5 });
  });

  it('gives upcoming points for a dated development before the close', () => {
    const r = scoreQuality(input(base({ releaseTime: null }), { debate: debate(debateFixtures.good) }));
    expect(part(r, 'upcoming')).toMatchObject({ points: 5, unknown: 0, basis: 'estimated' });
    const past = { ...debateFixtures.good, upcoming: [{ what: 'CPI print', date: '2026-12-01' }] };
    expect(part(scoreQuality(input(base({ releaseTime: null }), { debate: debate(past) })), 'upcoming')).toMatchObject({ points: 0, unknown: 0 });
    const late = { ...debateFixtures.good, upcoming: [{ what: 'later report', date: '2027-01-30' }] };
    expect(part(scoreQuality(input(base({ releaseTime: null }), { debate: debate(late) })), 'upcoming')).toMatchObject({ points: 0, unknown: 0 });
  });

  it('a rejected debate is a hard rejection', () => {
    const r = scoreQuality(input(base(), { debate: debate(debateFixtures.rejected) }));
    expect(r.decision).toBe('reject');
    expect(r.hardRejections).toEqual(expect.arrayContaining(['debate: completed_event', 'debate: the question does not match the conversation']));
  });
});

describe('module boundaries', () => {
  it('the score module does not load the Grok client', async () => {
    const fs = await import('node:fs');
    const src = fs.readFileSync('src/lib/x-intents-quality.ts', 'utf8');
    expect(src).not.toMatch(/from '@\/lib\/(xai|x-intents-scan|x-intents-debate)'/);
  });
});

describe('demand from public venue data (independent audit, phase 10): volume 5, liquidity 3, Probex interest 4, history 3', () => {
  const c = base({ question: 'Will the Federal Reserve cut rates by 25 bps at its December 9, 2026 meeting?', deadline: '2026-12-09', deadlineTime: '2026-12-09T19:00:00Z' });
  const venue = (over: object = {}) => ({ venue: 'polymarket' as const, url: 'https://polymarket.com/event/x', title: 'Will the Fed cut rates by 25bps at the December 2026 meeting?', yesPrice: 0.4, closesAt: '2026-12-09T19:00:00Z', ...over });
  const demand = (v: ReturnType<typeof venue> | null, complete = true) => part(scoreQuality(input(c, { venue: v, venueSearchComplete: complete })), 'demand');

  it.each([
    [250_000, 150_000, 8], [30_000, 20_000, 6], [6_000, 500, 4], [1_500, 0, 2], [50, 0, 1], [0, 0, 0],
  ])('24-hour volume $%d and liquidity $%d: %d of the 8 outside-demand points', (volume24hUsd, liquidityUsd, points) => {
    const d = demand(venue({ volume24hUsd, liquidityUsd }));
    expect(d).toMatchObject({ max: 15, points, unknown: 7, basis: 'measured' });
    expect(d.reasons.join(' ')).toMatch(/Probex interest and past performance are not measured/);
  });

  it('a missing number stays unknown, never low', () => {
    expect(demand(venue({ volume24hUsd: 30_000 }))).toMatchObject({ points: 4, unknown: 10 });
    expect(demand(venue({ liquidityUsd: 20_000 }))).toMatchObject({ points: 2, unknown: 12 });
  });

  it('no similar market: none of the outside demand; an incomplete search: all unknown', () => {
    expect(demand(null)).toMatchObject({ points: 0, unknown: 7, basis: 'measured' });
    expect(demand(null, false)).toMatchObject({ points: 0, unknown: 15, basis: 'missing' });
  });

  it('a related (not equivalent) market counts as an estimate', () => {
    const d = demand(venue({ title: 'Will the Fed cut rates by 50bps at the December 2026 meeting?', volume24hUsd: 250_000, liquidityUsd: 150_000 }));
    expect(d).toMatchObject({ points: 8, basis: 'estimated' });
    expect(d.reasons.join(' ')).toMatch(/similar market/);
  });
});
