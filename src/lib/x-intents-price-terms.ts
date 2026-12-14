/**
 * Price market terms against the oracle (X Intents V2 pre-live audit). A price market settles from the CoinGecko USD
 * price of one asset, at or above a threshold, at one exact moment (`deadlineTime`). This module checks that the
 * question and rule describe that moment and nothing else, and writes the canonical wording from those parameters.
 *
 * Times: every clock time is read with its zone (any capitalisation; UTC, GMT, Z and common local zones) and converted
 * against the oracle moment, so "19:00 ET" is accepted for 00:00 UTC on December 31 and "09:00 ET" is not. A time with no
 * zone is ambiguous and rejected. Dates: a date counts against the zone of the times in the same part of the text (a
 * parenthesis is its own part), with the year compared when it is stated.
 * No imports from x-intents-rules, so the rules can use it.
 */

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Names each oracle asset goes by: the symbol (upper case, as written) and common names (any case). */
export const ASSET_NAMES: Record<string, RegExp> = {
  BTC: /\bBTC\b|\bbitcoin\b/i, ETH: /\bETH\b|\bether(?:eum)?\b/i, SOL: /\bSOL\b|\bsolana\b/i, XRP: /\bXRP\b|\bripple\b/i,
  SUI: /\bSUI\b/, AVAX: /\bAVAX\b|\bavalanche\b/i, DOGE: /\bDOGE\b|\bdogecoin\b/i, BNB: /\bBNB\b|\bbinance[ -]?coin\b/i,
  LINK: /\bLINK\b|\bchainlink\b/i, TON: /\bTON\b|\btoncoin\b/i,
};
const DISPLAY_NAME: Record<string, string> = {
  BTC: 'Bitcoin', ETH: 'Ethereum', SOL: 'Solana', XRP: 'XRP', SUI: 'Sui', AVAX: 'Avalanche', DOGE: 'Dogecoin', BNB: 'BNB',
  LINK: 'Chainlink', TON: 'Toncoin',
};

/** Zones a draft may name: a fixed offset in minutes, or an IANA zone where daylight time applies. */
const ZONES: Record<string, number | string> = {
  UTC: 0, GMT: 0, Z: 0,
  ET: 'America/New_York', EST: -300, EDT: -240, CT: 'America/Chicago', CST: -360, CDT: -300,
  MT: 'America/Denver', MST: -420, MDT: -360, PT: 'America/Los_Angeles', PST: -480, PDT: -420,
  CET: 60, CEST: 120, BST: 60, IST: 330, JST: 540, AEST: 600, AEDT: 660, SGT: 480, HKT: 480,
};
const ZONE = Object.keys(ZONES).join('|');
const CLOCK = new RegExp(
  `(?<![\\d:.])(\\d{1,2})(?::([0-5]\\d))?(?::[0-5]\\d(?:\\.\\d+)?)?(?:\\s*(a\\.?m\\.?|p\\.?m\\.?)(?![a-z]))?(?:\\s*(${ZONE})\\b)?`, 'gi');
const WORD_TIME = new RegExp(`\\b(noon|midnight)\\b(?:\\s*(${ZONE})\\b)?`, 'gi');
const MONTH_ALT = MONTHS.map((m) => `${m}|${m.slice(0, 3)}`).join('|');
const ISO_DAY = /(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g;
const MONTH_FIRST = new RegExp(`\\b(${MONTH_ALT})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)(?:,?\\s+(\\d{4})(?!\\d))?`, 'gi');
const DAY_FIRST = new RegExp(`(?<![\\d-])(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_ALT})\\b\\.?(?:,?\\s+(\\d{4})(?!\\d))?`, 'gi');
const DOLLARS = /\$\s?(\d[\d,]*(?:\.\d+)?)\s*(k|m|b)?\b/gi;

type Local = { y: number; m: number; d: number; hm: string };
const pad = (n: number) => String(n).padStart(2, '0');

/** The oracle moment as a wall clock in a zone. */
function localAt(t: number, zone: string): Local {
  const z = ZONES[zone];
  if (typeof z === 'number') {
    const d = new Date(t + z * 60_000);
    return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), hm: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` };
  }
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: z, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
  }).formatToParts(new Date(t)).map((p) => [p.type, p.value]));
  return { y: Number(parts.year), m: Number(parts.month), d: Number(parts.day), hm: `${pad(Number(parts.hour) % 24)}:${parts.minute}` };
}

type TimeMention = { raw: string; hm: string | null; zone: string | null };

function timesIn(text: string): TimeMention[] {
  const out: TimeMention[] = [];
  for (const m of text.matchAll(CLOCK)) {
    const [raw, h, min, ampm, zone] = m;
    if (min === undefined && !ampm) continue; // a bare number is not a time
    let hour = Number(h);
    let valid = hour <= 23;
    if (ampm) {
      valid = hour >= 1 && hour <= 12;
      const pm = ampm.toLowerCase().startsWith('p');
      hour = (hour % 12) + (pm ? 12 : 0);
    }
    out.push({ raw: raw.trim(), hm: valid ? `${pad(hour)}:${min ?? '00'}` : null, zone: zone ? zone.toUpperCase() : null });
  }
  for (const m of text.matchAll(WORD_TIME)) {
    out.push({ raw: m[0].trim(), hm: m[1].toLowerCase() === 'noon' ? '12:00' : '00:00', zone: m[2] ? m[2].toUpperCase() : null });
  }
  return out;
}

type DateMention = { raw: string; y: number | null; m: number; d: number };

function datesIn(text: string): DateMention[] {
  const out: DateMention[] = [];
  const monthOf = (name: string) => MONTHS.findIndex((x) => x.slice(0, 3).toLowerCase() === name.slice(0, 3).toLowerCase()) + 1;
  for (const m of text.matchAll(ISO_DAY)) out.push({ raw: m[0], y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) });
  for (const m of text.matchAll(MONTH_FIRST)) out.push({ raw: m[0], y: m[3] ? Number(m[3]) : null, m: monthOf(m[1]), d: Number(m[2]) });
  for (const m of text.matchAll(DAY_FIRST)) out.push({ raw: m[0], y: m[3] ? Number(m[3]) : null, m: monthOf(m[2]), d: Number(m[1]) });
  return out.filter((x) => x.m >= 1 && x.d >= 1 && x.d <= 31);
}

/** The text split into its main part and each parenthesis; a zone alone in brackets, "(UTC)", stays with its time. */
function parts(text: string): string[] {
  const t = text.replace(new RegExp(`\\(\\s*(${ZONE})\\s*\\)`, 'gi'), ' $1');
  const asides = t.match(/\([^()]*\)/g) ?? [];
  return [t.replace(/\([^()]*\)/g, ' '), ...asides];
}

const isoDay = (l: Pick<Local, 'y' | 'm' | 'd'>) => `${l.y}-${pad(l.m)}-${pad(l.d)}`;
const sayDate = (x: DateMention) => (x.y ? isoDay({ y: x.y, m: x.m, d: x.d }) : `${pad(x.m)}-${pad(x.d)}`);

function timeConflicts(texts: string[], t: number): string[] {
  const out = new Set<string>();
  const utc = localAt(t, 'UTC');
  for (const text of texts) {
    for (const part of parts(text)) {
      const times = timesIn(part);
      const zones = new Set<string>();
      for (const tm of times) {
        if (tm.hm === null) { out.add(`the text states "${tm.raw}", which is not a valid clock time`); continue; }
        if (!tm.zone) { out.add(`the text states "${tm.raw}" with no time zone; the oracle reads the price at ${utc.hm} UTC`); continue; }
        const local = localAt(t, tm.zone);
        if (local.hm !== tm.hm) {
          out.add(tm.zone === 'UTC' || ZONES[tm.zone] === 0
            ? `the text states ${tm.hm} UTC but the oracle reads the price at ${utc.hm} UTC`
            : `the text states ${tm.hm} ${tm.zone} but the oracle reads the price at ${utc.hm} UTC (${local.hm} ${tm.zone})`);
        } else zones.add(tm.zone);
      }
      // Dates count against the zones of the times beside them; with no time in this part, against UTC.
      const allowed = (zones.size ? [...zones] : ['UTC']).map((z) => localAt(t, z));
      for (const dm of datesIn(part)) {
        const ok = allowed.some((l) => l.m === dm.m && l.d === dm.d && (dm.y === null || dm.y === l.y));
        if (!ok) out.add(`the text states the date ${sayDate(dm)} but the oracle reads the price on ${isoDay(utc)} UTC`);
      }
    }
  }
  return [...out];
}

/**
 * Where the question or rule contradicts the oracle's asset, threshold amount, time or date. Comparator and venue are
 * checked by the rules (priceWordingOk, priceVenueProblem); missing wording is a checklist gap, not a conflict here.
 */
export function priceContentConflicts(c: { question: string; rule: string; symbol?: string | null; threshold?: number | null; deadlineTime?: string | null }): string[] {
  const out: string[] = [];
  const texts = [c.question, c.rule];
  const symbol = (c.symbol ?? '').toUpperCase();
  const others = Object.keys(ASSET_NAMES).filter((s) => s !== symbol && texts.some((x) => ASSET_NAMES[s].test(x)));
  if (others.length) out.push(`the text names ${others.join(', ')} but the oracle reads ${symbol || 'another asset'}`);
  else if (ASSET_NAMES[symbol] && !ASSET_NAMES[symbol].test(c.question)) out.push(`the title does not name ${symbol}, the asset the oracle reads`);
  if (typeof c.threshold === 'number' && c.threshold > 0) {
    const wrong = new Set<string>();
    for (const text of texts) {
      for (const m of text.matchAll(DOLLARS)) {
        const scale = { k: 1e3, m: 1e6, b: 1e9 }[(m[2] ?? '').toLowerCase() as 'k' | 'm' | 'b'] ?? 1;
        const n = Number(m[1].replace(/,/g, '')) * scale;
        if (Number.isFinite(n) && Math.abs(n - c.threshold) > Math.max(1e-9, c.threshold * 1e-9)) wrong.add(m[0].trim());
      }
    }
    if (wrong.size) out.push(`the text names ${[...wrong].join(', ')} but the oracle threshold is $${c.threshold.toLocaleString('en-US')}`);
  }
  const t = c.deadlineTime ? Date.parse(c.deadlineTime) : Number.NaN;
  if (Number.isFinite(t)) out.push(...timeConflicts(texts, t));
  return out;
}

/** The question and rule for a price market, written from its oracle parameters. Null when a parameter is missing. */
export function canonicalPriceWording(p: { symbol?: string | null; threshold?: number | null; deadlineTime?: string | null }): { question: string; rule: string } | null {
  const symbol = (p.symbol ?? '').toUpperCase();
  const name = DISPLAY_NAME[symbol];
  const t = p.deadlineTime ? Date.parse(p.deadlineTime) : Number.NaN;
  if (!name || !(typeof p.threshold === 'number' && p.threshold > 0) || !Number.isFinite(t)) return null;
  const u = localAt(t, 'UTC');
  const when = `${u.hm} UTC on ${MONTHS[u.m - 1]} ${u.d}, ${u.y}`;
  const amount = `$${p.threshold.toLocaleString('en-US', { maximumFractionDigits: 8 })}`;
  const iso = new Date(t).toISOString().replace('.000Z', 'Z');
  const asset = name === symbol ? symbol : `${name} (${symbol})`;
  return {
    question: `Will ${asset} be at or above ${amount} at ${when}?`,
    rule: `YES if the CoinGecko USD price of ${symbol} is at or above ${amount} at ${when} (${iso}). NO otherwise.`,
  };
}
