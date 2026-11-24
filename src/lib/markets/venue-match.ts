import type { ArcSignalLiveMarket, LiveMarketSource } from './liveMarketTypes';

/**
 * Venues-disagree detector (rebuild plan Phase 3). Finds the same question listed on more than one venue
 * (Polymarket, Kalshi, Manifold) and measures how far apart their YES prices are. A large gap is the most tradeable
 * signal, so it ranks first in the promotion queue. Matches are automatic and shown as "possible match" until an
 * operator confirms them; only confirmed matches reach public pages. Pure functions, no I/O.
 */

const STOPWORDS = new Set([
  'will', 'the', 'a', 'an', 'be', 'of', 'in', 'on', 'by', 'to', 'at', 'for', 'before', 'after', 'and', 'or', 'is',
  'are', 'does', 'do', 'who', 'what', 'which', 'this', 'that', 'it', 'its', 'as', 'than', 'with', 'from', 'into',
]);

export const MATCH_THRESHOLD = 0.67;
/** Words that flip a question's meaning: both questions must use the same ones. */
const NEGATIONS = new Set(['not', 'no', 'never', 'fail', 'fails', 'lose', 'loses', 'without']);
const MAX_CLOSE_GAP_MS = 14 * 24 * 60 * 60 * 1000;

/** Lowercase tokens with filler words dropped and numbers written one way ("$100k", "$100,000" → "100000"). */
export function normalizeQuestion(question: string): string[] {
  let text = question.toLowerCase();
  while (/(\d),(\d{3})/.test(text)) text = text.replace(/(\d),(\d{3})/g, '$1$2');
  text = text.replace(/\$?(\d+(?:\.\d+)?)\s*(k|m|bn|b)\b/g, (_, n: string, unit: string) => {
    const scale = unit === 'k' ? 1e3 : unit === 'm' ? 1e6 : 1e9;
    return String(Math.round(Number(n) * scale));
  });
  const tokens = text.replace(/[^a-z0-9.]+/g, ' ').split(' ')
    .map((token) => token.replace(/^\.+|\.+$/g, ''))
    .filter((token) => token && !STOPWORDS.has(token));
  return [...new Set(tokens)];
}

const isNumber = (token: string) => /^\d+(\.\d+)?$/.test(token);

/**
 * Jaccard similarity of the token sets, 0–1. Questions whose numbers or years differ never match (0): "rates in 2026"
 * and "rates in 2027" are different markets however similar the words.
 */
export function questionSimilarity(a: string | string[], b: string | string[]): number {
  const ta = Array.isArray(a) ? a : normalizeQuestion(a);
  const tb = Array.isArray(b) ? b : normalizeQuestion(b);
  const na = ta.filter(isNumber).sort().join(',');
  const nb = tb.filter(isNumber).sort().join(',');
  if (na !== nb) return 0;
  const negA = ta.filter((token) => NEGATIONS.has(token)).sort().join(',');
  const negB = tb.filter((token) => NEGATIONS.has(token)).sort().join(',');
  if (negA !== negB) return 0;
  const sa = new Set(ta);
  const sb = new Set(tb);
  let shared = 0;
  for (const token of sa) if (sb.has(token)) shared += 1;
  const union = sa.size + sb.size - shared;
  return union === 0 ? 0 : shared / union;
}

export type VenueMember = { liveMarketId: string; source: LiveMarketSource; price: number; url: string; question?: string };
export type VenueGroup = { id: string; members: VenueMember[]; gapPoints: number };

function closeDatesCompatible(a?: string, b?: string) {
  if (!a || !b) return true;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return true;
  return Math.abs(ta - tb) <= MAX_CLOSE_GAP_MS;
}

const roundPoints = (value: number) => Math.round(value * 1000) / 10;

/** Groups markets that ask the same question on different venues; at most one market per venue in a group. */
export function matchAcrossVenues(markets: ArcSignalLiveMarket[]): VenueGroup[] {
  // Tokens once per market; the pair loop below runs for every cross-venue pair (Kalshi alone lists ~2,000).
  const tokens = markets.map((market) => normalizeQuestion(market.question));
  const pairs: { i: number; j: number; score: number }[] = [];
  for (let i = 0; i < markets.length; i += 1) {
    for (let j = i + 1; j < markets.length; j += 1) {
      const a = markets[i];
      const b = markets[j];
      if (a.source === b.source || a.category !== b.category) continue;
      if (!closeDatesCompatible(a.endDate, b.endDate)) continue;
      if (!tokens[i].some((token) => !isNumber(token) && tokens[j].includes(token))) continue;
      const score = questionSimilarity(tokens[i], tokens[j]);
      if (score >= MATCH_THRESHOLD) pairs.push({ i, j, score });
    }
  }
  pairs.sort((x, y) => y.score - x.score);
  const scoreOf = new Map(pairs.map(({ i, j, score }) => [`${i}:${j}`, score]));
  const matches = (i: number, j: number) => (scoreOf.get(i < j ? `${i}:${j}` : `${j}:${i}`) ?? 0) >= MATCH_THRESHOLD;

  const groupOf = new Map<number, number[]>();
  for (const { i, j } of pairs) {
    const gi = groupOf.get(i) ?? [i];
    const gj = groupOf.get(j) ?? [j];
    if (gi === gj) continue;
    const sources = new Set(gi.map((k) => markets[k].source));
    if (gj.some((k) => sources.has(markets[k].source))) continue;
    // Not transitive: every member of the merged group must match every other member directly.
    if (!gi.every((a) => gj.every((b) => matches(a, b)))) continue;
    const merged = [...gi, ...gj];
    for (const k of merged) groupOf.set(k, merged);
  }

  const seen = new Set<number[]>();
  const groups: VenueGroup[] = [];
  for (const members of groupOf.values()) {
    if (seen.has(members)) continue;
    seen.add(members);
    const list = members.map((k) => ({
      liveMarketId: markets[k].id,
      source: markets[k].source,
      price: markets[k].marketProbability,
      url: markets[k].sourceUrl,
      question: markets[k].question,
    })).sort((x, y) => x.liveMarketId.localeCompare(y.liveMarketId));
    const prices = list.map((member) => member.price);
    groups.push({
      id: `vg:${list[0].liveMarketId}`,
      members: list,
      gapPoints: roundPoints(Math.max(...prices) - Math.min(...prices)),
    });
  }
  return groups.sort((x, y) => y.gapPoints - x.gapPoints);
}

export function oddsGap(group: Pick<VenueGroup, 'members'> | null | undefined) {
  if (!group || group.members.length < 2) return null;
  const sorted = [...group.members].sort((x, y) => y.price - x.price);
  const high = sorted[0];
  const low = sorted[sorted.length - 1];
  return {
    gapPoints: roundPoints(high.price - low.price),
    high: { source: high.source, price: high.price },
    low: { source: low.source, price: low.price },
  };
}

/** Each matched market gets its group id, the other venues' prices and the group's gap. Unmatched markets are unchanged. */
export function attachVenueGroups(markets: ArcSignalLiveMarket[], groups: VenueGroup[]): ArcSignalLiveMarket[] {
  const byMarket = new Map<string, VenueGroup>();
  for (const group of groups) for (const member of group.members) byMarket.set(member.liveMarketId, group);
  return markets.map((market) => {
    const group = byMarket.get(market.id);
    if (!group) return market;
    return {
      ...market,
      venueGroupId: group.id,
      oddsGapPoints: group.gapPoints,
      otherVenues: group.members
        .filter((member) => member.liveMarketId !== market.id)
        .map((member) => ({ source: member.source, price: member.price, url: member.url, liveMarketId: member.liveMarketId, question: member.question })),
    };
  });
}
