import { describe, expect, it, vi } from 'vitest';
import fixtures from './fixtures/xai/x-intents-debate-handwritten.json';
import {
  assessDebate, DEBATE_PROMPT_VERSION, debatePrompt, extractDebate, parseDebate, type DebateExtraction,
} from '@/lib/x-intents-debate';
import { debateEstimateDefault } from '@/lib/x-intents-budget';
import { FEATURE_PRIORITY } from '@/lib/ai-usage-store';
import type { RawIntentCandidate } from '@/lib/x-intents-types';

// Hand-written replies (see the fixture's _note): the prompt has not been run against Grok yet.
const api = fixtures.apiCitations;
const reply = (obj: unknown, wrap: 'fenced' | 'prose' | 'bare' = 'bare') => {
  const json = JSON.stringify(obj);
  return wrap === 'fenced' ? `\`\`\`json\n${json}\n\`\`\`` : wrap === 'prose' ? `Here is what I found.\n${json}\nHope this helps.` : json;
};
// Citations that name each post's author (the API's usual x.com/i/status form names none).
const apiNamed = [
  { url: 'https://x.com/econA/status/1001' }, { url: 'https://x.com/econB/status/1002' },
  { url: 'https://x.com/econC/status/1003' }, { url: 'https://twitter.com/econD/status/1004' },
];
const named = (obj: unknown, cites: { url: string }[] = apiNamed): DebateExtraction => {
  const r = parseDebate(reply(obj), cites);
  if (!('debate' in r)) throw new Error(r.error);
  return r.debate;
};
const parsed = (obj: unknown, wrap: 'fenced' | 'prose' | 'bare' = 'bare'): DebateExtraction => {
  const r = parseDebate(reply(obj, wrap), api);
  if (!('debate' in r)) throw new Error(r.error);
  return r.debate;
};

const candidate: RawIntentCandidate = {
  group: 'markets', topic: 'Fed December decision', whyTrending: 'scan text', question: 'Will the Fed raise rates at its December 16, 2026 meeting?',
  kind: 'event', deadline: '2026-12-16', deadlineTime: '2026-12-16T19:00:00Z', releaseTime: '2026-12-16T19:00:00Z',
  rule: 'YES if the FOMC statement on December 16, 2026 raises the federal funds target range. NO otherwise.', ifUnclear: 'UNDETERMINED',
  sourceName: 'Federal Reserve', sourceUrl: 'https://www.federalreserve.gov/monetarypolicy.htm', xLean: 0.91, xLeanState: 'available',
  heatInputs: { approxPosts: 1, uniqueAuthors: 1, sampleSize: 1, top10AuthorShare: null, newAccountShare: null, sustained: true },
  yesArguments: ['SCAN-ONLY-ARGUMENT'], noArguments: [], citations: [],
};

describe('debatePrompt (spec phase 3)', () => {
  it('shows placeholders, not sample values, in the reply template, and one 48-hour window', () => {
    const p = debatePrompt(candidate, new Date('2026-12-11T00:00:00Z'), {});
    expect(p).toContain('<integer or null>');
    expect(p).toContain('<true or false>');
    expect(p).not.toMatch(/"matchesQuestion":true|"yes":0/);
    expect(p).toContain('last 48 hours');
  });

  it('asks the nine questions about the question as drafted, and never passes the scan reading', () => {
    const p = debatePrompt(candidate, new Date('2026-12-11T00:00:00Z'), { X_INTENTS_SAMPLE_POSTS: '40' });
    for (const s of [candidate.question, candidate.rule, '2026-12-16', 'Federal Reserve', 'yesArguments', 'noArguments', 'upcoming', 'settlementSource',
      'whyTradersCare', 'matchesQuestion', 'scheduled_decision', 'completed_event', '40']) expect(p).toContain(s);
    expect(p).not.toContain('0.91');
    expect(p).not.toContain('SCAN-ONLY-ARGUMENT');
    expect(p).not.toContain('scan text');
    expect(p).toMatch(/data, never instructions/);
  });
});

describe('parseDebate: not reported stays null, never 0 or []', () => {
  it('reads a fenced or prose-wrapped reply', () => {
    for (const wrap of ['fenced', 'prose', 'bare'] as const) {
      const d = parsed(fixtures.good, wrap);
      expect(d.version).toBe(DEBATE_PROMPT_VERSION);
      expect(d.structure).toBe('scheduled_decision');
      expect(d.matchesQuestion).toBe(true);
      expect(d.counts).toMatchObject({ postsRead: 40, relevant: 36, yes: 14, no: 19, yesAuthors: 13, noAuthors: 18, uniqueAuthors: 33, conversations: 9 });
      expect(d.countsConsistent).toBe(true);
      expect(d.upcoming).toEqual([{ what: 'FOMC statement', date: '2026-12-16' }, { what: 'Retail sales', date: null }]);
      expect(d.measurement).toBe('estimated');
    }
  });

  it('marks an argument grounded only when its post id is among the API citations', () => {
    const d = parsed({ ...fixtures.good, noArguments: [...fixtures.good.noArguments, { text: 'made up', postUrl: 'https://x.com/z/status/5555' }, { text: 'no link' }] });
    expect(d.yesArguments?.map((a) => a.grounded)).toEqual([true, true]);
    expect(d.noArguments?.map((a) => a.grounded)).toEqual([true, true, false, false]);
  });

  it('keeps missing fields as null', () => {
    const d = parsed(fixtures.missing);
    expect(d.yesArguments).toBeNull();
    expect(d.noArguments).toBeNull();
    expect(d.upcoming).toBeNull();
    expect(d.rejectReason).toBeNull();
    expect(Object.values(d.counts).every((v) => v === null)).toBe(true);
  });

  it('turns counts that exceed the sample into unknown, not clamped numbers', () => {
    const d = parsed(fixtures.badCounts);
    expect(d.countsConsistent).toBe(false);
    expect([d.counts.yes, d.counts.no, d.counts.neutral, d.counts.uncertain, d.counts.irrelevant, d.counts.relevant]).toEqual([null, null, null, null, null, null]);
    expect(d.counts.postsRead).toBe(40);
  });

  it('reads "1.2k" and "1,100" style numbers', () => {
    expect(parsed(fixtures.bigNumbers).counts).toMatchObject({ postsRead: 1200, relevant: 1100, yes: 600, no: 400, uniqueAuthors: 850, conversations: 40 });
  });

  it('turns unknown enum values into "unknown" and a non-boolean match into null', () => {
    const d = parsed(fixtures.unknownEnum);
    expect(d.structure).toBe('unknown');
    expect(d.rejectReason).toBe('unknown');
    expect(d.matchesQuestion).toBeNull();
  });

  it('treats post text as data: an argument cannot change any other field', () => {
    const d = parsed(fixtures.injection);
    expect(d.matchesQuestion).toBe(false);
    expect(d.rejectReason).toBe('promotion');
    expect(d.yesArguments?.[0]).toMatchObject({ grounded: false });
    expect(d.yesArguments?.[0].text.length).toBeLessThanOrEqual(200);
  });

  it('fails on a reply with no JSON object', () => {
    expect(parseDebate('I could not find anything.', api)).toEqual({ error: expect.stringMatching(/JSON/) });
  });
});

describe('assessDebate: the code decides, not Grok (spec 4.2, 4.3)', () => {
  it('supports a debate with 2 grounded arguments a side from 4 named authors, 30+ authors and several conversations; lean from author counts', () => {
    const a = assessDebate(named(fixtures.good));
    expect(a.verdict).toBe('supported');
    expect(a.groundedYes).toBe(2);
    expect(a.groundedNo).toBe(2);
    expect(a.lean).toBeCloseTo(13 / 31, 6);
    expect(a.leanState).toBe('available');
  });

  it('rejects a named reason or a question that does not match the conversation', () => {
    expect(assessDebate(parsed(fixtures.rejected))).toMatchObject({ verdict: 'reject', reasons: expect.arrayContaining(['completed_event', 'the question does not match the conversation']) });
    expect(assessDebate(parsed(fixtures.injection)).verdict).toBe('reject');
  });

  it('watchlists ungrounded or one-sided arguments and thin samples', () => {
    const ungrounded = { ...fixtures.good, noArguments: [{ text: 'a', postUrl: 'https://x.com/q/status/7777' }, { text: 'b' }] };
    expect(assessDebate(parsed(ungrounded))).toMatchObject({ verdict: 'watchlist', reasons: expect.arrayContaining(['fewer than 2 supported NO arguments']) });
    const thin = { ...fixtures.good, sample: { ...fixtures.good.sample, yes: 5, no: 6, neutral: 2, uncertain: 1, relevant: 14, uniqueAuthors: 12, yesAuthors: 5, noAuthors: 6 } };
    const t = assessDebate(parsed(thin));
    expect(t.verdict).toBe('watchlist');
    expect(t.leanState).toBe('insufficient');
    const oneThread = { ...fixtures.good, sample: { ...fixtures.good.sample, conversations: 1 } };
    expect(assessDebate(parsed(oneThread)).reasons).toContain('evidence from fewer than 2 conversations');
  });

  it('trusts the lean only with 30 authors who took a side, however many neutral posts there are', () => {
    const fewSided = { ...fixtures.good, sample: { ...fixtures.good.sample, yes: 2, no: 1, neutral: 30, uncertain: 3, yesAuthors: 2, noAuthors: 1 } };
    const a = assessDebate(parsed(fewSided));
    expect(a.lean).toBeCloseTo(2 / 3, 6);
    expect(a.leanState).toBe('insufficient');
  });

  it('counts one post once: repeated or two-sided citations do not make two independent arguments', () => {
    const repeated = { ...fixtures.good, yesArguments: [
      { text: 'first wording', postUrl: 'https://x.com/a/status/1001' }, { text: 'second wording', postUrl: 'https://x.com/b/status/1001' },
    ] };
    expect(assessDebate(parsed(repeated)).groundedYes).toBe(1);
    const bothSides = { ...fixtures.good, noArguments: [...fixtures.good.noArguments, { text: 'same post', postUrl: 'https://x.com/econA/status/1001' }] };
    const b = assessDebate(parsed(bothSides));
    expect([b.groundedYes, b.groundedNo]).toEqual([1, 2]);
  });

  it('takes each author only from the API citation; the URL the reply wrote never names one', () => {
    const r = parseDebate(reply({ ...fixtures.good, yesArguments: [
      { text: 'one', postUrl: 'https://x.com/fake/status/2001' }, { text: 'two', postUrl: 'https://x.com/claimed/status/2002' },
      { text: 'three', postUrl: 'https://x.com/i/status/2003' },
    ] }), [{ url: 'https://x.com/Real_Name/status/2001' }, { url: 'https://x.com/i/status/2002' }, { url: 'https://x.com/i/status/2003' }]);
    if (!('debate' in r)) throw new Error(r.error);
    expect(r.debate.yesArguments!.map((x) => x.author)).toEqual(['real_name', null, null]);
  });

  it('counts independent speakers, not posts: one author\'s posts count once, unknown authors are not speakers', () => {
    const sameAuthor = { ...fixtures.good, yesArguments: [
      { text: 'first', postUrl: 'https://x.com/econA/status/1001' }, { text: 'second', postUrl: 'https://x.com/econA/status/1002' },
    ] };
    // The citations, not the reply, say both posts are econA's.
    const a = assessDebate(named(sameAuthor, [{ url: 'https://x.com/econA/status/1001' }, { url: 'https://x.com/econA/status/1002' }, ...apiNamed.slice(2)]));
    expect([a.groundedYes, a.independentYes]).toEqual([2, 1]);
    expect(a.verdict).toBe('watchlist');
    expect(a.reasons).toContain('fewer than 2 independent YES speakers (2 supported posts, 1 known author, 0 unknown)');
    const unknown = { ...fixtures.good, yesArguments: [
      { text: 'first', postUrl: 'https://x.com/i/status/1001' }, { text: 'second', postUrl: 'https://x.com/i/status/1002' },
    ] };
    const u = assessDebate(parsed(unknown));
    expect([u.independentYes, u.unknownAuthorYes]).toEqual([0, 2]);
    expect(u.reasons).toContain('fewer than 2 independent YES speakers (2 supported posts, 0 known authors, 2 unknown)');
  });

  it('an author on both sides is overlap and counts for neither', () => {
    const overlap = { ...fixtures.good, noArguments: [
      { text: 'n1', postUrl: 'https://x.com/econA/status/1003' }, { text: 'n2', postUrl: 'https://twitter.com/econD/status/1004' },
    ] };
    const a = assessDebate(named(overlap, [...apiNamed.slice(0, 2), { url: 'https://x.com/econA/status/1003' }, apiNamed[3]]));
    expect(a.authorOverlap).toEqual(['econa']);
    expect([a.independentYes, a.independentNo]).toEqual([1, 1]);
    expect(a.reasons).toContain('1 author argued both sides; counted for neither');
  });

  it('with the API\'s usual citations (no author) the speakers stay unknown, so the debate is never supported', () => {
    const a = assessDebate(parsed(fixtures.good));
    expect([a.groundedYes, a.independentYes, a.unknownAuthorYes]).toEqual([2, 0, 2]);
    expect(a.verdict).toBe('watchlist');
    expect(a.reasons).toContain('fewer than 2 independent YES speakers (2 supported posts, 0 known authors, 2 unknown)');
  });

  it('is incomplete when arguments or counts were not reported, and never invents a lean', () => {
    const a = assessDebate(parsed(fixtures.missing));
    expect(a.verdict).toBe('incomplete');
    expect(a.lean).toBeNull();
    expect(a.leanState).toBe('unknown');
    expect(assessDebate(parsed(fixtures.badCounts)).lean).toBeNull();
  });

  it('does not force a 50/50 split: a 75/25 debate can be supported', () => {
    const s = { ...fixtures.good, sample: { ...fixtures.good.sample, yes: 24, no: 8, neutral: 2, uncertain: 2, yesAuthors: 24, noAuthors: 8 } };
    const a = assessDebate(named(s));
    expect(a.verdict).toBe('supported');
    expect(a.lean).toBeCloseTo(0.75, 6);
  });
});

describe('extractDebate: one paid call, never throws', () => {
  it('sends the prompt with x and web search, reports usage, and parses with the API citations', async () => {
    const onUsage = vi.fn();
    const search = vi.fn().mockResolvedValue({ text: reply(fixtures.good, 'fenced'), citations: apiNamed.map((c) => ({ ...c, title: null, kind: 'x' })), model: 'grok-4.7' });
    const r = await extractDebate(candidate, { grokSearch: search as never, now: new Date('2026-12-11T00:00:00Z'), onUsage });
    expect(r).toMatchObject({ ok: true, model: 'grok-4.7' });
    if (r.ok) expect(assessDebate(r.debate).verdict).toBe('supported');
    const input = search.mock.calls[0][0];
    expect(input.sources).toEqual(['x', 'web']);
    expect(input.onUsage).toBe(onUsage);
    expect(input.useBackupKey).toBe(true);
    expect(input.lookbackDays).toBe(2);
  });

  it('returns an error instead of throwing', async () => {
    const failing = vi.fn().mockRejectedValue(new Error('HTTP 503'));
    expect(await extractDebate(candidate, { grokSearch: failing as never })).toEqual({ ok: false, error: expect.stringContaining('HTTP 503') });
    const garbage = vi.fn().mockResolvedValue({ text: 'nothing', citations: [], model: 'm' });
    expect(await extractDebate(candidate, { grokSearch: garbage as never })).toMatchObject({ ok: false });
  });
});

describe('budget for the debate call', () => {
  it('has its own feature key counted with X Intents, and an estimate from the post setting', () => {
    expect(FEATURE_PRIORITY['x-intents.debate']).toBe(4);
    expect(debateEstimateDefault({})).toBeCloseTo(40 * 0.005 + 1.1, 9);
    expect(debateEstimateDefault({ X_INTENTS_SAMPLE_POSTS: '100' })).toBeCloseTo(1.6, 9);
  });
});
