import { describe, expect, it } from 'vitest';
import { authorOf, outcomeSupport, rankShadow, shadowConfig, shortlistOf, sideAuthors } from '@/lib/x-intents-shadow';
import type { DebateArgument, DebateExtraction } from '@/lib/x-intents-debate-assess';
import type { QualityResult } from '@/lib/x-intents-quality';

const arg = (url: string | null, grounded = true): DebateArgument => ({ text: 't', postUrl: url, grounded });
const debate = (yes: DebateArgument[] | null, no: DebateArgument[] | null, matchesQuestion: boolean | null = true) =>
  ({ yesArguments: yes, noArguments: no, matchesQuestion }) as unknown as DebateExtraction;
const q = (lower: number, upper: number, hard: string[] = []) =>
  ({ lower, upper, hardRejections: hard, decision: hard.length ? 'reject' : 'eligible' }) as unknown as QualityResult;

describe('shadowConfig: paid enrichment is off by default', () => {
  it('needs X_INTENTS_SHADOW_ENRICH=true and the shadow score; the recheck has its own flag', () => {
    expect(shadowConfig({})).toEqual({ enrich: false, shortlist: 3, recheck: false, enrichPass: false });
    expect(shadowConfig({ X_INTENTS_SHADOW_ENRICH: 'true' }).enrich).toBe(false);
    expect(shadowConfig({ X_INTENTS_SHADOW_ENRICH: 'true', X_INTENTS_QUALITY_SCORE: 'shadow', X_INTENTS_SHADOW_SHORTLIST: '50' }))
      .toEqual({ enrich: true, shortlist: 10, recheck: false, enrichPass: false });
    expect(shadowConfig({ X_INTENTS_RECHECK: 'true' }).recheck).toBe(true);
  });
});

describe('sideAuthors: distinct authors per side, from the handles in cited post URLs (spec 3.2)', () => {
  it('reads the handle from x.com and twitter.com URLs, and none from /i/ links', () => {
    expect(authorOf('https://x.com/Alice_1/status/123')).toBe('alice_1');
    expect(authorOf('https://twitter.com/bob/status/9')).toBe('bob');
    expect(authorOf('https://x.com/i/status/123')).toBeNull();
    expect(authorOf('https://x.com/i/web/status/123')).toBeNull();
    expect(authorOf(null)).toBeNull();
  });

  const cited = (...urls: string[]) => urls.map((url) => ({ url }));

  it('verified: each side has at least two distinct authors, read from the URLs the API cited', () => {
    const s = sideAuthors(debate(
      [arg('https://x.com/a/status/1'), arg('https://x.com/b/status/2')],
      [arg('https://x.com/c/status/3'), arg('https://x.com/d/status/4'), arg('https://x.com/z/status/5', false)],
    ), cited('https://x.com/a/status/1', 'https://x.com/b/status/2', 'https://x.com/c/status/3', 'https://x.com/d/status/4'));
    expect(s).toMatchObject({ independence: 'verified', yes: { posts: 2, authors: 2 }, no: { posts: 2, authors: 2 } });
  });

  it('not independent: one author makes every YES argument', () => {
    const s = sideAuthors(debate(
      [arg('https://x.com/a/status/1'), arg('https://x.com/A/status/2')],
      [arg('https://x.com/c/status/3'), arg('https://x.com/d/status/4')],
    ), cited('https://x.com/a/status/1', 'https://x.com/A/status/2', 'https://x.com/c/status/3', 'https://x.com/d/status/4'));
    expect(s.independence).toBe('not_independent');
    expect(s.reasons.join(' ')).toMatch(/YES arguments come from 1 author/);
  });

  it('unverified when the API cited a post without its author (x.com/i/status), whatever handle the model wrote', () => {
    // The real API cites x.com/i/status/<id> (all 39 X citations in the recorded 2026-12-05 scan): no author.
    const s = sideAuthors(debate(
      [arg('https://x.com/econA/status/1'), arg('https://x.com/econB/status/2')],
      [arg('https://x.com/econC/status/3'), arg('https://x.com/econD/status/4')],
    ), cited('https://x.com/i/status/1', 'https://x.com/i/status/2', 'https://x.com/i/status/3', 'https://x.com/i/status/4'));
    expect(s.independence).toBe('unverified');
    expect(s.reasons.join(' ')).toMatch(/author identity is not available/);
  });

  it('unverified when the arguments were not reported', () => {
    expect(sideAuthors(debate(null, null), []).independence).toBe('unverified');
  });
});

describe('outcomeSupport: the model said whether the posts are about this exact outcome; Probex did not read them', () => {
  it('keeps the three states apart', () => {
    expect(outcomeSupport(debate([], [], true)).state).toBe('model_confirmed');
    expect(outcomeSupport(debate([], [], false)).state).toBe('model_denied');
    expect(outcomeSupport(debate([], [], null)).state).toBe('not_reported');
    expect(outcomeSupport(debate([], [], true)).note).toMatch(/API cited/);
  });
});

describe('shortlists', () => {
  it('shortlistOf: best upper bound first, hard rejections out, at most n', () => {
    const items = [
      { key: 'a', quality: q(50, 70) },
      { key: 'b', quality: q(60, 95) },
      { key: 'c', quality: q(80, 99, ['duplicate']) },
      { key: 'd', quality: q(65, 95) },
    ];
    expect(shortlistOf(items, 2).map((i) => i.key)).toEqual(['d', 'b']);
  });

  it('rankShadow: by the enriched lower bound; a reviewer REJECT or a hard rejection goes last', () => {
    const ranked = rankShadow([
      { key: 'a', quality: q(70, 90), review: 'APPROVE' },
      { key: 'b', quality: q(85, 92), review: 'REJECT' },
      { key: 'c', quality: q(75, 80), review: null },
      { key: 'd', quality: q(90, 95, ['answer public']), review: 'APPROVE' },
    ]);
    expect(ranked.map((i) => i.key)).toEqual(['c', 'a', 'd', 'b']);
  });
});
