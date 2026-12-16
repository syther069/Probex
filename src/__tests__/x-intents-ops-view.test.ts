import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { XIntent } from '@/lib/x-intents-types';
import {
  applyEdits, awaitingProposal, deadlineAt, editRefusal, isIntentId, organizeIntents, parseDecideBody, settlementConflicts,
} from '@/app/ops/intents/intent-view';
import { IntentCard } from '@/app/ops/intents/IntentCard';

const NOW = new Date('2026-12-05T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

const intent = (over: Partial<XIntent> = {}): XIntent => ({
  id: '11111111-1111-4111-8111-111111111111', chainId: 5042002, status: 'draft', group: 'world', kind: 'event', category: 'POLITICS',
  ladderId: null, ladderStep: null, topic: 'Shutdown', question: 'Will OPM report offices closed?', rule: 'YES if the OPM page says closed.',
  ifUnclear: 'NO', deadline: '2026-12-12', deadlineTime: null, sourceName: 'OPM', sourceUrl: 'https://www.opm.gov/status',
  symbol: null, threshold: null, watchWord: null, heat: 50, heatFlags: [], peakHeat: 50, xLean: 0.42, xLeanState: 'available', counterCitations: [], evidence: null, activityState: null, lastObservedAt: null, lastVerifiedAt: null, lastVerifyFailedAt: null, heatHistory: [], approxPosts: 1200,
  venue: null, counterCase: null, citations: [], model: 'grok-4', createdAt: hoursAgo(1), decidedAt: null, publishedMarketId: null, error: null,
  ...over,
});

describe('isIntentId', () => {
  it('accepts a UUID and nothing else', () => {
    expect(isIntentId('11111111-1111-4111-8111-111111111111')).toBe(true);
    for (const bad of ['', 'abc', '11111111-1111-4111-8111-11111111111g', "1' or 1=1 --", '../x']) expect(isIntentId(bad)).toBe(false);
  });
});

describe('parseDecideBody', () => {
  it('accepts approved or rejected, with optional trimmed string edits', () => {
    expect(parseDecideBody({ decision: 'approved' })).toEqual({ ok: true, decision: 'approved', edits: {} });
    expect(parseDecideBody({ decision: 'approved', edits: { question: '  New Q?  ', rule: 'R', ifUnclear: 'NO' } }))
      .toEqual({ ok: true, decision: 'approved', edits: { question: 'New Q?', rule: 'R', ifUnclear: 'NO' } });
  });

  it('ignores edits on a rejection', () => {
    expect(parseDecideBody({ decision: 'rejected', edits: { question: 'x' } })).toEqual({ ok: true, decision: 'rejected', edits: {} });
  });

  it('refuses any other decision', () => {
    for (const decision of [undefined, 'publish', 'APPROVED', 1, null]) expect(parseDecideBody({ decision }).ok).toBe(false);
    expect(parseDecideBody(null).ok).toBe(false);
    expect(parseDecideBody('approved').ok).toBe(false);
  });

  it('refuses edits that are not strings, empty, too long, or unknown fields', () => {
    const bad = [
      { question: 5 }, { rule: ['a'] }, { question: '   ' }, { question: 'q'.repeat(301) }, { rule: 'r'.repeat(1001) },
      { ifUnclear: 'u'.repeat(1001) }, { sourceUrl: 'https://evil.example' }, 'edits', [],
    ];
    for (const edits of bad) expect(parseDecideBody({ decision: 'approved', edits }).ok).toBe(false);
    expect(parseDecideBody({ decision: 'approved', edits: { question: 'q'.repeat(300), rule: 'r'.repeat(1000) } }).ok).toBe(true);
  });
});

describe('deadlineAt', () => {
  it('uses the exact UTC time when set, else the end of the UTC day', () => {
    expect(deadlineAt(intent({ deadline: '2026-12-12' }))).toBe(Date.parse('2026-12-12T23:59:59Z'));
    expect(deadlineAt(intent({ deadline: '2026-12-12', deadlineTime: '2026-12-12T16:00:00.000Z' }))).toBe(Date.parse('2026-12-12T16:00:00Z'));
  });
});

describe('organizeIntents', () => {
  it('puts fresh drafts first, grouped by ladder with steps in order, hottest first', () => {
    const list = [
      intent({ id: 'single', heat: 30 }),
      intent({ id: 'L-2', ladderId: 'L', ladderStep: 2, heat: 70 }),
      intent({ id: 'L-1', ladderId: 'L', ladderStep: 1, heat: 70 }),
      intent({ id: 'old', createdAt: hoursAgo(13) }),
      intent({ id: 'ap', status: 'approved' }),
      intent({ id: 'pub', status: 'published', publishedMarketId: '0xabc' }),
      intent({ id: 'rej', status: 'rejected' }),
      intent({ id: 'exp', status: 'expired' }),
      intent({ id: 'fail', status: 'failed', error: 'boom' }),
    ];
    const v = organizeIntents(list, NOW);
    expect(v.waiting.map((g) => g.steps.map((s) => s.id))).toEqual([['L-1', 'L-2'], ['single']]);
    expect(v.waiting[0].ladderId).toBe('L');
    expect(v.waiting[1].ladderId).toBeNull();
    expect(v.approved.map((g) => g.steps.map((s) => s.id))).toEqual([['ap']]);
    expect(v.published.map((g) => g.steps.map((s) => s.id))).toEqual([['pub']]);
    // A draft older than 12 h is closed even before the job marks it expired.
    expect(v.closed.map((i) => i.id).sort()).toEqual(['exp', 'fail', 'old', 'rej']);
  });
});

describe('awaitingProposal', () => {
  it('lists published event and word_watch intents whose deadline has passed', () => {
    const list = [
      intent({ id: 'due', status: 'published', deadline: '2026-12-01' }),
      intent({ id: 'word', status: 'published', kind: 'word_watch', deadline: '2026-12-04' }),
      intent({ id: 'today', status: 'published', deadline: '2026-12-05' }),
      intent({ id: 'price', status: 'published', kind: 'price', deadline: '2026-12-01' }),
      intent({ id: 'draft', status: 'draft', deadline: '2026-12-01' }),
    ];
    expect(awaitingProposal(list, NOW).map((i) => i.id)).toEqual(['due', 'word']);
  });
});

describe('IntentCard', () => {
  const html = (i: XIntent) => renderToStaticMarkup(createElement(IntentCard, { intent: i }));

  it('says the lean is unknown, or from a sample too small to trust, instead of showing it as a plain number', () => {
    expect(html(intent({ xLean: null, xLeanState: 'unknown' }))).toContain('X lean unknown');
    expect(html(intent({ xLean: 0.8, xLeanState: 'insufficient' }))).toContain('from a sample too small to trust');
    expect(html(intent({ xLean: 0.8, xLeanState: 'insufficient' }))).not.toContain('X leans 80% YES');
  });

  it('keeps discovery and counter-case citations apart and shows the activity state', () => {
    const out = html(intent({
      citations: [{ url: 'https://x.com/a/status/1', title: null, kind: 'x' }],
      counterCitations: [{ url: 'https://www.bls.gov/x', title: 'BLS', kind: 'web' }],
      activityState: 'stale',
    }));
    expect(out).toMatch(/Discovery:.*x\.com\/a\/status\/1.*Other side:.*bls\.gov/s);
    expect(out).toContain('Stale: not seen for 24 h');
  });

  it('shows the terms, source link, lean, Grok estimate and the first-on-Probex badge', () => {
    const out = html(intent({ counterCase: 'Talks may close the gap.', citations: [{ url: 'https://x.com/a/status/1', title: null, kind: 'x' }] }));
    for (const part of ['Will OPM report offices closed?', 'YES if the OPM page says closed.', 'If unclear', 'href="https://www.opm.gov/status"',
      'X leans 42% YES', 'Grok estimate', 'First on Probex', 'The other side', 'Talks may close the gap.', 'href="https://x.com/a/status/1"',
      'grok-4', 'Politics and world', 'POLITICS']) expect(out).toContain(part);
  });

  it('shows flag badges and a warning for coordinated activity', () => {
    const out = html(intent({ heatFlags: ['coordinated', 'new_accounts', 'spike'] }));
    for (const part of ['Coordinated', 'New accounts', 'Spike', 'may be coordinated']) expect(out).toContain(part);
    expect(html(intent())).not.toContain('may be coordinated');
  });

  it('shows the venue match instead of the badge, and the UTC time for price intents', () => {
    const out = html(intent({ kind: 'price', group: 'markets', category: 'CRYPTO', deadlineTime: '2026-12-12T16:00:00.000Z',
      venue: { venue: 'kalshi', url: 'https://kalshi.com/m', title: 'Kalshi market', yesPrice: 0.37 } }));
    expect(out).toContain('href="https://kalshi.com/m"');
    expect(out).toContain('37%');
    expect(out).not.toContain('First on Probex');
    expect(out).toContain('16:00 UTC');
  });
});

describe('editRefusal (approval edits)', () => {
  it('allows wording edits on a single event or Word Watch intent', () => {
    expect(editRefusal(intent(), { question: 'Will OPM say closed?', rule: 'YES if closed.', ifUnclear: 'NO' })).toBeNull();
    expect(editRefusal(intent({ kind: 'word_watch', watchWord: 'tariff' }), { rule: 'YES if the word appears.' })).toBeNull();
  });

  it('refuses question or rule edits on a price intent, but allows ifUnclear', () => {
    const price = intent({ kind: 'price', symbol: 'BTC', threshold: 100000, deadlineTime: '2026-12-12T16:00:00Z' });
    const msg = 'Price wording cannot be edited; reject it and let the next scan redraft it.';
    expect(editRefusal(price, { question: 'Will BTC be below $100,000?' })).toBe(msg);
    expect(editRefusal(price, { rule: 'YES if BTC is below.' })).toBe(msg);
    expect(editRefusal(price, { ifUnclear: 'UNDETERMINED' })).toBeNull();
  });

  it('refuses any wording edit on a ladder step', () => {
    expect(editRefusal(intent({ ladderId: 'lad-1', ladderStep: 1 }), { ifUnclear: 'NO' })).toMatch(/Ladder wording cannot be edited/);
  });

  it('has nothing to refuse when there are no edits', () => {
    expect(editRefusal(intent({ kind: 'price', ladderId: 'lad-1' }), {})).toBeNull();
  });
});

describe('applyEdits', () => {
  it('lays the edited fields over the stored row and keeps the rest', () => {
    const merged = applyEdits(intent(), { question: 'Will OPM say offices are closed?' });
    expect(merged.question).toBe('Will OPM say offices are closed?');
    expect(merged.rule).toBe('YES if the OPM page says closed.');
    expect(merged.sourceUrl).toBe('https://www.opm.gov/status');
  });
});

describe('settlementConflicts and the acknowledgement (independent audit, phase 11)', () => {
  const withCheck = (verdict: string, reasons = ['r']) => intent({ evidence: { shadow: { sourceCheck: { status: 'done', value: { verdict, reasons } } } } as never });

  it('names a blocking source-check verdict with its reasons, and nothing else', () => {
    expect(settlementConflicts(withCheck('reference_period_mismatch', ['the source reports December 2026']))).toEqual([
      'source check: reference period mismatch: the source reports December 2026',
    ]);
    for (const v of ['schedule_mismatch', 'before_close', 'indicator_mismatch']) expect(settlementConflicts(withCheck(v))).toHaveLength(1);
    for (const v of ['confirmed', 'partial', 'not_found', 'cannot_tell']) expect(settlementConflicts(withCheck(v))).toEqual([]);
    expect(settlementConflicts(intent())).toEqual([]);
  });

  it('parseDecideBody keeps acknowledgeConflict only when it is exactly true on an approval', () => {
    expect(parseDecideBody({ decision: 'approved', acknowledgeConflict: true })).toEqual({ ok: true, decision: 'approved', edits: {}, acknowledgeConflict: true });
    expect(parseDecideBody({ decision: 'approved', acknowledgeConflict: 'yes' })).toEqual({ ok: true, decision: 'approved', edits: {} });
    expect(parseDecideBody({ decision: 'rejected', acknowledgeConflict: true })).toEqual({ ok: true, decision: 'rejected', edits: {} });
  });
});

describe('settlementConflicts: structured checklist conflicts from the quality score', () => {
  it('includes the settlement hard rejections and not the other ones, without repeating the source-check line', () => {
    const i = intent({ evidence: { quality: { hardRejections: [
      'settlement: the rule names Coinbase but the oracle reads CoinGecko',
      'outcome horizon is outside 24 hours to under one year',
    ] } } as never });
    expect(settlementConflicts(i)).toEqual(['settlement checklist: the rule names Coinbase but the oracle reads CoinGecko']);
  });
});
