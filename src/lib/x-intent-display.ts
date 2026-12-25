/**
 * X Intents market page (docs/superpowers/specs/2026-12-05-x-intents-design.md, task T8): pure display helpers.
 * Reads the `xIntent` block a published X Intent market stores in its analysis, tolerating missing fields, and
 * decides the badges and the gap wording. Every URL here is model output, so only http(s) links survive.
 */
import { gapBadge, isCooling } from '@/lib/x-intents-rules';
import type { ActivityState, HeatFlag, IntentCitation, IntentKind, LeanState, VenueMatch } from '@/lib/x-intents-types';

export type XIntentDisplay = {
  /** 'calendar': the idea came from an official calendar, not from a debate on X. Older markets have no origin and came from X. */
  origin: 'x' | 'calendar';
  kind: IntentKind | null;
  rule: string | null;
  ifUnclear: string | null;
  sourceName: string | null;
  sourceUrl: string | null;
  watchWord: string | null;
  /** Share (0..1) of X posts expecting YES, only when it came from an adequate sample. */
  xLean: number | null;
  /** Why xLean is missing: unknown (no reading), insufficient (thin sample), and so on. */
  xLeanState: LeanState;
  counterCase: string | null;
  /** null: checked, no similar market (First on Probex). undefined: not known. */
  venue: VenueMatch | null | undefined;
  ladderId: string | null;
  ladderStep: number | null;
  citations: IntentCitation[];
};

/** The live part, read from x_intents by /api/x-intents/by-market/[marketId]. */
export type XIntentLive = {
  heat: number; peakHeat: number; heatFlags: HeatFlag[]; status: string;
  /** Migration 016; null on older rows (Cooling then falls back to heat against peak). */
  activityState?: ActivityState | null;
};

export type XIntentBadge = { key: 'from-x' | 'pick' | 'first' | 'venue' | 'coordinated' | 'cooling' | 'awaiting'; label: string; href?: string };

const KINDS = new Set<IntentKind>(['price', 'event', 'word_watch']);
const HEAT_FLAGS = new Set<HeatFlag>(['coordinated', 'new_accounts', 'spike', 'thin_sample', 'single_thread']);
const LEAN_STATES = new Set<LeanState>(['available', 'insufficient', 'unknown', 'unavailable', 'stale']);
const ACTIVITY_STATES = new Set<ActivityState>(['active', 'cooling', 'awaiting_update', 'stale', 'unknown']);
const VENUE_NAMES: Record<VenueMatch['venue'], string> = { kalshi: 'Kalshi', polymarket: 'Polymarket' };
const SIDE_NAMES = { x: 'X', market: 'the market', ai: 'the AI' } as const;

export function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? value : null;
  } catch {
    return null;
  }
}

const isProbability = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

export function formatPercent(p: number | null): string {
  return p !== null && isProbability(p) ? `${Math.round(p * 100)}%` : '—';
}

/** Keeps only the heat flags the scorer knows. */
export function knownHeatFlags(value: unknown): HeatFlag[] {
  return Array.isArray(value) ? value.filter((f): f is HeatFlag => typeof f === 'string' && HEAT_FLAGS.has(f as HeatFlag)) : [];
}

function parseVenue(value: unknown): VenueMatch | null | undefined {
  if (value === null) return null;
  if (!value || typeof value !== 'object') return undefined;
  const v = value as Record<string, unknown>;
  const url = safeHttpUrl(v.url);
  if ((v.venue !== 'kalshi' && v.venue !== 'polymarket') || !url) return undefined;
  return { venue: v.venue, url, title: text(v.title) ?? '', yesPrice: isProbability(v.yesPrice) ? v.yesPrice : null };
}

function parseCitations(value: unknown): IntentCitation[] {
  if (!Array.isArray(value)) return [];
  const out: IntentCitation[] = [];
  for (const c of value) {
    if (!c || typeof c !== 'object') continue;
    const r = c as Record<string, unknown>;
    const url = safeHttpUrl(r.url);
    if (url) out.push({ url, title: text(r.title), kind: r.kind === 'x' ? 'x' : 'web' });
  }
  return out;
}

/** The X Intent block of a market's analysis (object or JSON string), or null when the market is not an X Intent. */
/**
 * The lean to show and its state. Markets published before the lean had a state stored 0.5 when Grok gave no reading, so
 * a stateless 0.5 (or no number) reads as unknown. Only an available lean is shown as a percentage.
 */
function displayLean(value: unknown, stateValue: unknown): { xLean: number | null; xLeanState: LeanState } {
  const lean = isProbability(value) ? value : null;
  const state = typeof stateValue === 'string' && LEAN_STATES.has(stateValue as LeanState)
    ? stateValue as LeanState
    : (lean === null || lean === 0.5 ? 'unknown' : 'available');
  return { xLean: state === 'available' ? lean : null, xLeanState: state };
}

/** A label for a lean that is not shown as a number. */
export function leanNote(state: LeanState): string | null {
  return ({ available: null, insufficient: 'Sample too small', unknown: 'No reading', unavailable: 'Check failed', stale: 'Out of date' } as const)[state];
}

/** The activity state from a stored value, or null. */
export function knownActivityState(value: unknown): ActivityState | null {
  return typeof value === 'string' && ACTIVITY_STATES.has(value as ActivityState) ? value as ActivityState : null;
}

export function parseXIntentDisplay(analysis: unknown): XIntentDisplay | null {
  let a: unknown = analysis;
  if (typeof a === 'string') {
    try { a = JSON.parse(a); } catch { return null; }
  }
  if (!a || typeof a !== 'object' || (a as { source?: unknown }).source !== 'x-intent') return null;
  const raw = (a as { xIntent?: unknown }).xIntent;
  const x = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  return {
    origin: x.origin === 'calendar' ? 'calendar' : 'x',
    kind: typeof x.kind === 'string' && KINDS.has(x.kind as IntentKind) ? x.kind as IntentKind : null,
    rule: text(x.rule),
    ifUnclear: text(x.ifUnclear),
    sourceName: text(x.sourceName),
    sourceUrl: safeHttpUrl(x.sourceUrl),
    watchWord: text(x.watchWord),
    ...displayLean(x.xLean, x.xLeanState),
    counterCase: text(x.counterCase),
    venue: parseVenue(x.venue),
    ladderId: text(x.ladderId),
    ladderStep: typeof x.ladderStep === 'number' && Number.isFinite(x.ladderStep) ? x.ladderStep : null,
    citations: parseCitations(x.citations),
  };
}

/**
 * The source an event or word_watch intent settles from, as named on the intent. Price intents keep the price feed
 * copy, so they return null (as does anything without a source name).
 */
export function xIntentOwnSource(intent: XIntentDisplay | null): { name: string; url: string | null } | null {
  if (!intent || !intent.sourceName || (intent.kind !== 'event' && intent.kind !== 'word_watch')) return null;
  return { name: intent.sourceName, url: intent.sourceUrl };
}

/** Idea 2: the Gap badge text, naming the two sides that differ most. All values are 0..1 or null. */
export function gapSummary(v: { x: number | null; market: number | null; ai: number | null }): { gap: boolean; text: string | null } {
  const clean = (p: number | null) => (p !== null && isProbability(p) ? p : null);
  const g = gapBadge({ x: clean(v.x), market: clean(v.market), ai: clean(v.ai) });
  if (!g.gap || !g.between) return { gap: false, text: null };
  const [a, b] = g.between;
  return { gap: true, text: `Gap: ${SIDE_NAMES[a]} and ${SIDE_NAMES[b]} differ by ${Math.round(g.largest * 100)} points` };
}

/** What the market is called on cards and pages. */
export const xIntentLabel = (intent: Pick<XIntentDisplay, 'origin'>) => (intent.origin === 'calendar' ? 'Probex pick' : 'X Intent');

/** Ideas 5, 6 and 8: which badges show. Coordinated and Cooling need the live read. */
export function xIntentBadges(intent: XIntentDisplay, live: XIntentLive | null): XIntentBadge[] {
  const badges: XIntentBadge[] = [intent.origin === 'calendar' ? { key: 'pick', label: 'Probex pick' } : { key: 'from-x', label: 'From X' }];
  if (intent.venue === null) badges.push({ key: 'first', label: 'First on Probex' });
  else if (intent.venue) {
    const name = VENUE_NAMES[intent.venue.venue];
    const price = intent.venue.yesPrice !== null ? ` (YES ${formatPercent(intent.venue.yesPrice)})` : '';
    badges.push({ key: 'venue', label: `Similar on ${name}${price}`, href: intent.venue.url });
  }
  if (live?.heatFlags.includes('coordinated')) badges.push({ key: 'coordinated', label: 'Coordinated' });
  const state = live?.activityState ?? null;
  if (state) {
    // Not seen lately, or the last check failed: the last heat is not current, so neither Cooling nor hot is claimed.
    if (state === 'cooling') badges.push({ key: 'cooling', label: 'Cooling' });
    else if (state !== 'active') badges.push({ key: 'awaiting', label: 'Activity awaiting update' });
  } else if (live && isCooling(live.heat, live.peakHeat)) {
    badges.push({ key: 'cooling', label: 'Cooling' });
  }
  return badges;
}
