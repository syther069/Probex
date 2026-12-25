import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  formatPercent,
  gapSummary,
  leanNote,
  parseXIntentDisplay,
  safeHttpUrl,
  xIntentBadges,
  xIntentOwnSource,
  type XIntentDisplay,
  type XIntentLive, xIntentLabel
} from '@/lib/x-intent-display';
import { XIntentPanelView } from '@/components/markets/XIntentPanel';

const clean = (s: string) => s.replace(/<!-- -->/g, '');

const analysis = {
  source: 'x-intent',
  summary: 'ignored',
  xIntent: {
    id: 'xi-1',
    kind: 'event',
    rule: 'YES if the Federal Reserve announces a 25bp cut on federalreserve.gov by 2026-12-17.',
    ifUnclear: 'UNDETERMINED: the market is voided and stakes are refunded.',
    sourceName: 'Federal Reserve',
    sourceUrl: 'https://www.federalreserve.gov/newsevents/pressreleases.htm',
    watchWord: null,
    xLean: 0.7,
    counterCase: 'Recent inflation prints were above target, so the committee may hold.',
    venue: null,
    ladderId: null,
    ladderStep: null,
    heatAtPublish: 64,
    group: 'markets',
    citations: [
      { url: 'https://x.com/someone/status/1', title: null, kind: 'x' },
      { url: 'https://www.bls.gov/cpi/', title: 'CPI release', kind: 'web' },
      { url: 'javascript:alert(1)', title: 'bad', kind: 'web' },
    ],
  },
};

describe('safeHttpUrl', () => {
  it('keeps http and https URLs only', () => {
    expect(safeHttpUrl('https://example.gov/a')).toBe('https://example.gov/a');
    expect(safeHttpUrl('http://example.gov/a')).toBe('http://example.gov/a');
    expect(safeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(safeHttpUrl('data:text/html,hi')).toBeNull();
    expect(safeHttpUrl('not a url')).toBeNull();
    expect(safeHttpUrl(42)).toBeNull();
    expect(safeHttpUrl(null)).toBeNull();
  });
});

describe('formatPercent', () => {
  it('rounds a 0..1 probability to a whole percent', () => {
    expect(formatPercent(0.7)).toBe('70%');
    expect(formatPercent(0.456)).toBe('46%');
    expect(formatPercent(0)).toBe('0%');
    expect(formatPercent(1)).toBe('100%');
  });
  it('shows a dash for a missing or invalid value', () => {
    expect(formatPercent(null)).toBe('—');
    expect(formatPercent(Number.NaN)).toBe('—');
    expect(formatPercent(1.5)).toBe('—');
    expect(formatPercent(-0.1)).toBe('—');
  });
});

describe('parseXIntentDisplay', () => {
  it('reads the X Intent block from an object or a JSON string', () => {
    const fromObject = parseXIntentDisplay(analysis);
    const fromString = parseXIntentDisplay(JSON.stringify(analysis));
    expect(fromObject).toEqual(fromString);
    expect(fromObject).toMatchObject({
      kind: 'event',
      sourceName: 'Federal Reserve',
      sourceUrl: 'https://www.federalreserve.gov/newsevents/pressreleases.htm',
      xLean: 0.7,
      venue: null,
      ladderId: null,
    });
  });

  it('returns null for markets that are not X Intents', () => {
    expect(parseXIntentDisplay(undefined)).toBeNull();
    expect(parseXIntentDisplay(null)).toBeNull();
    expect(parseXIntentDisplay('not json')).toBeNull();
    expect(parseXIntentDisplay({ source: 'arcsignal', probability: 60 })).toBeNull();
    expect(parseXIntentDisplay({ source: 'polymarket' })).toBeNull();
  });

  it('drops unsafe URLs from the source and citations', () => {
    const d = parseXIntentDisplay({ ...analysis, xIntent: { ...analysis.xIntent, sourceUrl: 'javascript:void(0)' } })!;
    expect(d.sourceUrl).toBeNull();
    expect(d.citations.map((c) => c.url)).toEqual(['https://x.com/someone/status/1', 'https://www.bls.gov/cpi/']);
  });

  it('tolerates missing fields', () => {
    const d = parseXIntentDisplay({ source: 'x-intent' })!;
    expect(d).not.toBeNull();
    expect(d).toMatchObject({ kind: null, rule: null, ifUnclear: null, sourceName: null, sourceUrl: null, xLean: null, counterCase: null, ladderId: null });
    expect(d.citations).toEqual([]);
    // A missing venue key means "not known", not "first on Probex".
    expect(d.venue).toBeUndefined();
  });

  it('rejects an out-of-range xLean and an unknown kind', () => {
    const d = parseXIntentDisplay({ source: 'x-intent', xIntent: { xLean: 1.4, kind: 'banana' } })!;
    expect(d.xLean).toBeNull();
    expect(d.kind).toBeNull();
  });

  it('keeps a venue match with a safe URL and drops one without', () => {
    const venue = { venue: 'kalshi', url: 'https://kalshi.com/markets/kxfed', title: 'Fed decision', yesPrice: 0.21 };
    expect(parseXIntentDisplay({ source: 'x-intent', xIntent: { venue } })!.venue).toEqual(venue);
    expect(parseXIntentDisplay({ source: 'x-intent', xIntent: { venue: { ...venue, url: 'ftp://x' } } })!.venue).toBeUndefined();
    expect(parseXIntentDisplay({ source: 'x-intent', xIntent: { venue: { ...venue, venue: 'other' } } })!.venue).toBeUndefined();
  });
});

describe('X lean on the market page (plan 1.3)', () => {
  const lean = (xLean: unknown, xLeanState?: unknown) => {
    const d = parseXIntentDisplay({ ...analysis, xIntent: { ...analysis.xIntent, xLean, xLeanState } })!;
    return { xLean: d.xLean, xLeanState: d.xLeanState };
  };

  it('reads a market published before lean states: 0.5 was the old "no reading", any other number is a real lean', () => {
    expect(lean(0.5)).toEqual({ xLean: null, xLeanState: 'unknown' });
    expect(lean(0.7)).toEqual({ xLean: 0.7, xLeanState: 'available' });
    expect(lean(undefined)).toEqual({ xLean: null, xLeanState: 'unknown' });
  });

  it('shows a number only for an available lean, and a note otherwise', () => {
    expect(lean(null, 'insufficient')).toEqual({ xLean: null, xLeanState: 'insufficient' });
    expect(lean(0.5, 'available')).toEqual({ xLean: 0.5, xLeanState: 'available' });
    expect(leanNote('available')).toBeNull();
    expect(leanNote('insufficient')).toBe('Sample too small');
    expect(leanNote('unknown')).toBe('No reading');
  });

  it('renders "No reading" instead of 50% for an unknown lean', () => {
    const intent = parseXIntentDisplay({ ...analysis, xIntent: { ...analysis.xIntent, xLean: 0.5 } })!;
    const html = clean(renderToStaticMarkup(createElement(XIntentPanelView, { intent, marketYes: 0.45, aiYes: null, live: null })));
    expect(html).toContain('No reading');
    expect(html).not.toContain('50%');
  });
});

describe('gapSummary', () => {
  it('names the two sides that differ most when the gap is 20 points or more', () => {
    expect(gapSummary({ x: 0.7, market: 0.45, ai: 0.5 })).toEqual({ gap: true, text: 'Gap: X and the market differ by 25 points' });
    expect(gapSummary({ x: 0.55, market: 0.52, ai: 0.8 })).toEqual({ gap: true, text: 'Gap: the market and the AI differ by 28 points' });
    expect(gapSummary({ x: 0.2, market: null, ai: 0.6 })).toEqual({ gap: true, text: 'Gap: X and the AI differ by 40 points' });
  });
  it('shows no badge below 20 points or with fewer than two sides', () => {
    expect(gapSummary({ x: 0.6, market: 0.5, ai: 0.55 })).toEqual({ gap: false, text: null });
    expect(gapSummary({ x: 0.9, market: null, ai: null })).toEqual({ gap: false, text: null });
  });
});

describe('xIntentBadges', () => {
  const base = parseXIntentDisplay(analysis)!;
  const live = (over: Partial<XIntentLive> = {}): XIntentLive => ({ heat: 60, peakHeat: 70, heatFlags: [], status: 'published', ...over });
  const keys = (d: XIntentDisplay, l: XIntentLive | null) => xIntentBadges(d, l).map((b) => b.key);

  it('uses the stored activity state: Cooling, or "awaiting update" when not seen or the check failed', () => {
    expect(keys(base, live({ activityState: 'active', heat: 10, peakHeat: 90 }))).not.toContain('cooling');
    expect(keys(base, live({ activityState: 'cooling' }))).toContain('cooling');
    for (const state of ['awaiting_update', 'stale', 'unknown'] as const) {
      const k = keys(base, live({ activityState: state, heat: 10, peakHeat: 90 }));
      expect(k).toContain('awaiting');
      expect(k).not.toContain('cooling');
    }
  });

  it('falls back to heat against peak when the row has no activity state yet', () => {
    expect(keys(base, live({ activityState: null, heat: 10, peakHeat: 90 }))).toContain('cooling');
    expect(keys(base, live({ heat: 60, peakHeat: 70 }))).not.toContain('awaiting');
  });

  it('always labels the market From X, and First on Probex when no venue matched', () => {
    expect(keys(base, null)).toEqual(['from-x', 'first']);
  });

  it('shows neither First on Probex nor a venue link when the venue is unknown', () => {
    expect(keys({ ...base, venue: undefined }, null)).toEqual(['from-x']);
  });

  it('links a similar venue market with its price as a reference', () => {
    const badges = xIntentBadges({ ...base, venue: { venue: 'polymarket', url: 'https://polymarket.com/event/x', title: 'X', yesPrice: 0.33 } }, null);
    expect(badges.map((b) => b.key)).toEqual(['from-x', 'venue']);
    expect(badges[1]).toMatchObject({ label: 'Similar on Polymarket (YES 33%)', href: 'https://polymarket.com/event/x' });
    const noPrice = xIntentBadges({ ...base, venue: { venue: 'kalshi', url: 'https://kalshi.com/m', title: 'K', yesPrice: null } }, null);
    expect(noPrice[1]).toMatchObject({ label: 'Similar on Kalshi' });
  });

  it('adds Coordinated and Cooling only from the live read', () => {
    expect(keys(base, live({ heatFlags: ['coordinated', 'spike'] }))).toEqual(['from-x', 'first', 'coordinated']);
    expect(keys(base, live({ heat: 30, peakHeat: 70 }))).toEqual(['from-x', 'first', 'cooling']);
    expect(keys(base, live({ heat: 36, peakHeat: 70 }))).toEqual(['from-x', 'first']);
  });
});

describe('XIntentPanelView', () => {
  const intent = parseXIntentDisplay(analysis)!;
  const render = (props: Partial<Parameters<typeof XIntentPanelView>[0]> = {}) =>
    clean(renderToStaticMarkup(createElement(XIntentPanelView, { intent, marketYes: 0.45, aiYes: null, live: null, ...props })));

  it('shows how the market settles, with the source linked and the dispute note', () => {
    const out = render();
    expect(out).toContain('How this settles');
    expect(out).toContain('href="https://www.federalreserve.gov/newsevents/pressreleases.htm"');
    expect(out).toContain('Federal Reserve');
    expect(out).toContain(intent.rule!);
    expect(out).toContain('If unclear: UNDETERMINED');
    expect(out).toContain('anyone can dispute it during the dispute window');
    expect(out).not.toContain('Watched word');
  });

  it('shows the watched word for Word Watch', () => {
    const out = render({ intent: { ...intent, kind: 'word_watch', watchWord: 'tariff' } });
    expect(out).toContain('Watched word');
    expect(out).toContain('tariff');
  });

  it('shows the three-way view, a dash for a missing side, and the Gap badge', () => {
    const out = render();
    expect(out).toContain('X says');
    expect(out).toContain('70%');
    expect(out).toContain('Market says');
    expect(out).toContain('45%');
    expect(out).toContain('AI says');
    expect(out).toContain('—');
    expect(out).toContain('Gap: X and the market differ by 25 points');
  });

  it('shows the other side with its citations', () => {
    const out = render();
    expect(out).toContain('The other side');
    expect(out).toContain('Recent inflation prints');
    expect(out).toContain('Post 1 on X');
    expect(out).toContain('CPI release');
    expect(out).not.toContain('javascript:');
  });

  it('shows the badges and the ladder line', () => {
    const out = render({ intent: { ...intent, ladderId: 'lad-1', ladderStep: 2 }, live: { heat: 10, peakHeat: 80, heatFlags: ['coordinated'], status: 'published' } });
    expect(out).toContain('From X');
    expect(out).toContain('First on Probex');
    expect(out).toContain('Coordinated');
    expect(out).toContain('Cooling');
    expect(out).toContain('Part of a ladder');
  });

  it('adds no mainnet copy and no emojis', () => {
    const out = render();
    expect(out.toLowerCase()).not.toContain('mainnet');
    expect(out).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});

describe('xIntentOwnSource: the named settlement source of event and word_watch intents', () => {
  const analysis = (kind: string, extra: Record<string, unknown> = {}) => ({
    source: 'x-intent', xIntent: { kind, sourceName: 'G20 host site', sourceUrl: 'https://g20.org', ...extra },
  });

  it('returns the named source for event and word_watch intents', () => {
    expect(xIntentOwnSource(parseXIntentDisplay(analysis('event')))).toEqual({ name: 'G20 host site', url: 'https://g20.org' });
    expect(xIntentOwnSource(parseXIntentDisplay(analysis('word_watch')))).toEqual({ name: 'G20 host site', url: 'https://g20.org' });
  });

  it('drops an unsafe link but keeps the name', () => {
    expect(xIntentOwnSource(parseXIntentDisplay(analysis('event', { sourceUrl: 'javascript:alert(1)' })))).toEqual({ name: 'G20 host site', url: null });
  });

  it('is null for price intents, non-intents and intents with no source name', () => {
    expect(xIntentOwnSource(parseXIntentDisplay(analysis('price')))).toBeNull();
    expect(xIntentOwnSource(null)).toBeNull();
    expect(xIntentOwnSource(parseXIntentDisplay(analysis('event', { sourceName: '  ' })))).toBeNull();
  });

  it('drops a source URL that is not http(s), so it is never used as a link (review)', () => {
    const bad = { source: 'x-intent', xIntent: { kind: 'event', sourceName: 'X', sourceUrl: 'javascript:alert(1)' } };
    expect(xIntentOwnSource(parseXIntentDisplay(bad))).toEqual({ name: 'X', url: null });
  });
});

describe('markets that did not come from X', () => {
  const analysis = (origin?: string) => ({ source: 'x-intent', xIntent: { kind: 'event', venue: undefined, ...(origin ? { origin } : {}) } });
  it('are called a Probex pick, never From X', () => {
    const pick = parseXIntentDisplay(analysis('calendar'))!;
    expect(xIntentLabel(pick)).toBe('Probex pick');
    expect(xIntentBadges(pick, null).map((b) => b.label)).toEqual(['Probex pick']);
  });
  it('older markets and markets from X keep their label', () => {
    for (const a of [analysis(), analysis('x')]) {
      const x = parseXIntentDisplay(a)!;
      expect(xIntentLabel(x)).toBe('X Intent');
      expect(xIntentBadges(x, null)[0].label).toBe('From X');
    }
  });
});
