import { describe, expect, it } from 'vitest';
import { scoreHeat, sampleAdequate, MIN_CONCENTRATION_SAMPLE } from '@/lib/x-intents-rules';
import { counterCasePrompt, parseScan } from '@/lib/x-intents-scan';
import type { HeatInputs, RawIntentCandidate } from '@/lib/x-intents-types';

const healthy: HeatInputs = { approxPosts: 20_000, uniqueAuthors: 80, sampleSize: 100, top10AuthorShare: 0.15, newAccountShare: 0.05, sustained: true };

describe('sample-size-aware coordination (plan 1.2)', () => {
  it('needs at least 30 sampled posts before any concentration verdict', () => {
    expect(MIN_CONCENTRATION_SAMPLE).toBe(30);
    expect(sampleAdequate({ ...healthy, sampleSize: 29 })).toBe(false);
    expect(sampleAdequate({ ...healthy, sampleSize: 30 })).toBe(true);
  });

  it('14 posts from 14 different authors is a thin sample, not coordination', () => {
    const s = scoreHeat({ approxPosts: 5000, uniqueAuthors: 14, sampleSize: 14, top10AuthorShare: 0.71, newAccountShare: 0, sustained: true });
    expect(s.flags).toContain('thin_sample');
    expect(s.flags).not.toContain('coordinated');
  });

  it('a thin sample ranks below the same topic with a verified healthy sample', () => {
    const thin = scoreHeat({ ...healthy, sampleSize: 12, uniqueAuthors: 12, top10AuthorShare: 0.83 });
    expect(thin.heat).toBeLessThan(scoreHeat(healthy).heat);
  });

  it('missing sample data is never read as healthy', () => {
    const none = scoreHeat({ approxPosts: 20_000, uniqueAuthors: 0, sampleSize: 0, top10AuthorShare: null, newAccountShare: null, sustained: true });
    expect(none.flags).toContain('thin_sample');
    expect(none.heat).toBeLessThan(scoreHeat(healthy).heat);
  });

  it('flags a few authors writing most of an adequate sample', () => {
    // 100 posts, 15 authors: the top 10 could hold about 67% with an even spread; 95% is far above that.
    expect(scoreHeat({ ...healthy, uniqueAuthors: 15, top10AuthorShare: 0.95 }).flags).toContain('coordinated');
    expect(scoreHeat({ ...healthy, uniqueAuthors: 15, top10AuthorShare: 0.7 }).flags).not.toContain('coordinated');
    expect(scoreHeat({ ...healthy, top10AuthorShare: 0.45 }).flags).toContain('coordinated');
  });

  it('flags repeated text as coordinated even when authors differ', () => {
    expect(scoreHeat({ ...healthy, repeatedTextShare: 0.4 }).flags).toContain('coordinated');
    expect(scoreHeat({ ...healthy, repeatedTextShare: 0.1 }).flags).not.toContain('coordinated');
  });

  it('a viral single thread with many independent authors is flagged single_thread, not coordinated', () => {
    const s = scoreHeat({ ...healthy, topThreadShare: 0.7 });
    expect(s.flags).toContain('single_thread');
    expect(s.flags).not.toContain('coordinated');
  });

  it('unknown shares never trigger or clear a flag on their own', () => {
    const s = scoreHeat({ ...healthy, top10AuthorShare: null, newAccountShare: null });
    expect(s.flags).not.toContain('coordinated');
    expect(s.flags).not.toContain('new_accounts');
  });
});

const item = {
  topic: 'Fed December decision', whyTrending: 'Traders split on a cut', question: 'Will the Fed cut rates on Dec 16, 2026?',
  kind: 'event', deadline: '2026-12-16', rule: 'YES if the FOMC statement lowers the target range.', ifUnclear: 'UNDETERMINED',
  sourceName: 'Federal Reserve', sourceUrl: 'https://www.federalreserve.gov/monetarypolicy.htm',
  heatInputs: { approxPosts: 20000, uniqueAuthors: 41, sampleSize: 50, top10AuthorShare: 0.22, newAccountShare: 0.04, sustained: true },
  citations: ['https://x.com/a/status/1'],
};
const reply = (items: unknown[]) => JSON.stringify({ topics: items });
const first = (it: unknown) => parseScan('markets', reply([it])).candidates[0];

describe('unknown sentiment stays unknown (plan 1.3)', () => {
  it('a missing lean is null with state unknown, never 0.5', () => {
    const c = first({ ...item });
    expect(c.xLean).toBeNull();
    expect(c.xLeanState).toBe('unknown');
  });

  it('a lean from an adequate sample is available', () => {
    const c = first({ ...item, xLean: 0.62 });
    expect(c.xLean).toBe(0.62);
    expect(c.xLeanState).toBe('available');
  });

  it('a lean from a thin sample is kept but marked insufficient', () => {
    const c = first({ ...item, xLean: 0.7, heatInputs: { ...item.heatInputs, sampleSize: 9, uniqueAuthors: 8 } });
    expect(c.xLean).toBe(0.7);
    expect(c.xLeanState).toBe('insufficient');
  });

  it('missing author shares are null, not 0', () => {
    const c = first({ ...item, heatInputs: { approxPosts: 100, sampleSize: 40, uniqueAuthors: 30 } });
    expect(c.heatInputs.top10AuthorShare).toBeNull();
    expect(c.heatInputs.newAccountShare).toBeNull();
  });

  it('the counter-case does not claim what X expects when the lean is unknown or thin', () => {
    const base = first({ ...item }) as RawIntentCandidate;
    const prompt = counterCasePrompt(base);
    expect(prompt).toMatch(/strongest case for NO/);
    expect(prompt).not.toMatch(/Most posts on X expect/);
    const thin = counterCasePrompt({ ...base, xLean: 0.2, xLeanState: 'insufficient' });
    expect(thin).toMatch(/strongest case for NO/);
    expect(counterCasePrompt({ ...base, xLean: 0.2, xLeanState: 'available' })).toMatch(/strongest case for YES/);
  });
});

describe('topic evidence is kept per topic (plan 1.4)', () => {
  it('never borrows scan-wide citations for a topic that cited nothing', () => {
    const c = first({ ...item, citations: [] });
    expect(c.citations).toEqual([]);
  });

  it('keeps the arguments, post counts and sample signals Grok gave', () => {
    const c = first({
      ...item, xLean: 0.6, yesArguments: ['Inflation cooled', 'Two members hinted'], noArguments: ['Jobs stayed strong'],
      neutralPosts: 12, irrelevantPosts: 30, heatInputs: { ...item.heatInputs, repeatedTextShare: 0.05, topThreadShare: 0.2 },
    });
    expect(c.yesArguments).toEqual(['Inflation cooled', 'Two members hinted']);
    expect(c.noArguments).toEqual(['Jobs stayed strong']);
    expect(c.neutralPosts).toBe(12);
    expect(c.irrelevantPosts).toBe(30);
    expect(c.heatInputs.repeatedTextShare).toBe(0.05);
    expect(c.heatInputs.topThreadShare).toBe(0.2);
  });
});
