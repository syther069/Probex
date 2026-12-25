import { outcomeFromDraft } from '@/lib/x-intents-outcome';

/**
 * Results that a fixed rule can read from the official source a market names: the Federal Reserve's statement and minutes,
 * Bureau of Labor Statistics figures and the Bureau of Economic Analysis price release. Nothing here interprets text: the
 * market's YES rule must have one of the exact shapes below, the page must be the one of that date or month, and its sentence
 * must have the known form. Anything else is null (no reader) or an open answer with the reason, and the owner reads the
 * source. The address is built here and never taken from the market, whose link only says which institution it names.
 */
export type OfficialMarket = { kind: string | null; question: string | null; rule: string | null; sourceUrl: string | null };
export type OfficialReading = { answer: 'YES' | 'NO' | null; value: string | null; sourceUrl: string; reason: string };

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTH = `(${MONTHS.join('|')})`;
const monthNumber = (name: string) => MONTHS.findIndex((m) => m.toLowerCase() === name.toLowerCase()) + 1;
const pad = (n: number) => String(n).padStart(2, '0');

const ENTITIES: Record<string, string> = { amp: '&', nbsp: ' ', quot: '"', apos: "'", ndash: '-', mdash: '-', lt: '<', gt: '>' };
/** One line of plain text: no tags, one kind of dash and space. */
const plain = (html: string) => html
  .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ')
  .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n))).replace(/&([a-z]+);/gi, (all, name: string) => ENTITIES[name.toLowerCase()] ?? all)
  .replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s+/g, ' ').trim();

/** The page, or null when it does not exist (yet). Any other failure throws: that is not an answer. */
async function getText(url: string): Promise<string | null> {
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(8_000), headers: { 'user-agent': 'Mozilla/5.0 (compatible)' } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${new URL(url).hostname} answered ${response.status}`);
  return response.text();
}

function names(sourceUrl: string | null, host: string): boolean {
  try {
    const name = sourceUrl ? new URL(sourceUrl).hostname.toLowerCase() : '';
    return name === host || name.endsWith(`.${host}`);
  } catch {
    return false;
  }
}

/** What has to be true for YES, without the NO part, which often names the same numbers the other way round. */
const yesClause = (rule: string) => /^\s*YES if\s+([\s\S]+?)(?=\s+NO\s+(?:if|otherwise)\b|$)/i.exec(rule)?.[1].replace(/[\u2010-\u2015\u2212]/g, '-') ?? null;

const only = <T,>(values: T[], key: (v: T) => string = String): T | null => (new Set(values.map(key)).size === 1 ? values[0] : null);
const open = (sourceUrl: string, reason: string): OfficialReading => ({ answer: null, value: null, sourceUrl, reason });
const notYet = (sourceUrl: string, what: string) => open(sourceUrl, `${what} is not published yet.`);
const unread = (sourceUrl: string) => open(sourceUrl, 'The page does not have the wording this check knows. Read it yourself and choose.');

// ---------------------------------------------------------------------------------------------------------------
// Federal Reserve

type Day = { year: number; month: number; day: number };
/** The last day of the one meeting the texts name. Null when they name none or several. */
function meetingDay(text: string): Day | null {
  const found = [...text.matchAll(new RegExp(`\\b${MONTH} (?:\\d{1,2}\\s?-\\s?)?(\\d{1,2}),? (\\d{4})\\b`, 'gi'))]
    .map((m) => ({ year: Number(m[3]), month: monthNumber(m[1]), day: Number(m[2]) }));
  return only(found, (d) => `${d.year}-${d.month}-${d.day}`);
}
const stamp = (d: Day) => `${d.year}${pad(d.month)}${pad(d.day)}`;
const written = (d: Day) => new RegExp(`\\b${MONTHS[d.month - 1]} (?:\\d{1,2}-)?${d.day}, ${d.year}\\b`);

const RATE = '\\d+(?:\\.\\d+)?(?:-\\d\\/\\d)?';
const RANGE = `(${RATE})\\s*(?:percent|%)?\\s*(?:to|-)\\s*(${RATE})\\s*(?:percent|%)`;
/** "3-3/4" and "3.75" are the same rate. */
function rate(text: string): number {
  const fraction = /^(\d+)-(\d)\/(\d)$/.exec(text);
  return fraction ? Number(fraction[1]) + Number(fraction[2]) / Number(fraction[3]) : Number(text);
}
const MOVES = { raise: /\b(?:raises?|increases?|hikes?)\b/i, cut: /\b(?:lowers?|cuts?|reduces?|decreases?)\b/i, hold: /\b(?:maintains?|holds?|keeps?|leaves?|unchanged)\b/i } as const;
type Move = keyof typeof MOVES;
const moveIn = (text: string) => only((Object.keys(MOVES) as Move[]).filter((m) => MOVES[m].test(text)));

async function fedStatement(yes: string, all: string): Promise<OfficialReading | null> {
  const day = meetingDay(all);
  if (!day || !/\btarget range\b/i.test(yes) || !/\bfederal funds\b/i.test(yes)) return null;
  const ranges = [...yes.matchAll(new RegExp(RANGE, 'g'))].map((m) => [rate(m[1]), rate(m[2])] as const);
  const wanted = only(ranges, (r) => r.join());
  // Without a range the rule must be about the direction alone: a size ("by 50 basis points") needs a reader of its own.
  const move = ranges.length === 0 && !/percent|%|basis point/i.test(yes) ? moveIn(yes) : null;
  if (!wanted && !move) return null;
  const url = `https://www.federalreserve.gov/newsevents/pressreleases/monetary${stamp(day)}a.htm`;
  const page = await getText(url);
  if (page === null) return notYet(url, 'The statement');
  const text = plain(page);
  const decisions = [...text.matchAll(new RegExp(`\\bCommittee decided to (\\w+) the target range for the federal funds rate\\b[^.]{0,60}?\\b(?:to|at) ${RANGE}`, 'g'))];
  if (decisions.length !== 1 || !written(day).test(text)) return unread(url);
  const [, verb, low, high] = decisions[0];
  const decided = moveIn(verb);
  if (!decided) return unread(url);
  const yesIsTrue = wanted ? rate(low) === wanted[0] && rate(high) === wanted[1] : decided === move;
  return {
    answer: yesIsTrue ? 'YES' : 'NO', value: `The Committee decided to ${verb} the target range: ${rate(low)} to ${rate(high)} percent`, sourceUrl: url,
    reason: 'Read from the statement of that meeting.',
  };
}

async function fedMinutes(yes: string, all: string): Promise<OfficialReading | null> {
  const day = meetingDay(all);
  const word = only([...yes.matchAll(/\bexact (?:whole )?word ["'\u201c\u2018]?([a-z]+)\b/gi)].map((m) => m[1].toLowerCase()));
  if (!day || !word || !/\bminutes of the Federal Open Market Committee\b/i.test(yes) || !/\bcontains?\b/i.test(yes) || /\b(?:not|without|times?)\b/i.test(yes)) return null;
  const url = `https://www.federalreserve.gov/monetarypolicy/fomcminutes${stamp(day)}.htm`;
  const page = await getText(url);
  if (page === null) return notYet(url, 'The minutes document');
  const article = /<div[^>]*\bid="article"[^>]*>([\s\S]*?)(?:<div[^>]*\bid="lastUpdate"|$)/i.exec(page);
  const text = article ? plain(article[1]) : '';
  if (!/Minutes of the Federal Open Market Committee/i.test(text) || !written(day).test(text)) return unread(url);
  const whole = [...text.matchAll(new RegExp(`(?<![\\w-])${word}(?![\\w-])`, 'gi'))].length;
  if (!whole && new RegExp(`\\b${word}\\b`, 'i').test(text)) return open(url, `"${word}" appears only inside a word with a hyphen. Read it yourself and choose.`);
  return {
    answer: whole ? 'YES' : 'NO', value: `"${word}" appears ${whole} time${whole === 1 ? '' : 's'} in the minutes`, sourceUrl: url, reason: 'Counted as a whole word in the minutes of that meeting.',
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Figures compared with one threshold

type Comparator = 'at_or_above' | 'above' | 'at_or_below' | 'below';
type Threshold = { comparator: Comparator; value: number };
const NUMBER = '(-?\\d[\\d,]*(?:\\.\\d+)?)';
const UNIT = '\\s*(percent|%|thousand|k|million)?';
const COMPARISONS: [Comparator, string][] = [
  ['at_or_above', `\\b(?:at least|at or above|no less than)\\s+${NUMBER}${UNIT}`], ['at_or_above', `${NUMBER}${UNIT}(?:\\s+jobs)?\\s+or\\s+(?:more|higher|above|greater)\\b`],
  ['above', `(?<!or )\\b(?:more than|above|greater than|higher than|over|exceed(?:s|ed|ing)?)\\s+${NUMBER}${UNIT}`],
  ['at_or_below', `\\b(?:at most|at or below|no more than)\\s+${NUMBER}${UNIT}`], ['at_or_below', `${NUMBER}${UNIT}(?:\\s+jobs)?\\s+or\\s+(?:less|lower|below|fewer)\\b`],
  ['below', `(?<!or )\\b(?:less than|below|under|lower than|fewer than)\\s+${NUMBER}${UNIT}`],
];
const SCALE: Record<string, number> = { thousand: 1_000, k: 1_000, million: 1_000_000 };

/** Every comparison a text makes. */
const thresholds = (text: string): Threshold[] => COMPARISONS.flatMap(([comparator, pattern]) => [...text.matchAll(new RegExp(pattern, 'gi'))]
  // "no less than" and "no more than" also contain "less than" and "more than".
  .filter((m) => !(comparator === 'above' || comparator === 'below') || !/\bno $/i.test(text.slice(0, m.index)))
  .map((m) => ({ comparator, value: Number(m[1].replace(/,/g, '')) * (SCALE[m[2]?.toLowerCase() ?? ''] ?? 1) })));

/** The one comparison of the YES rule. Null when it makes none or several, or when the question compares differently. */
function oneThreshold(question: string, yes: string): Threshold | null {
  const key = (t: Threshold) => `${t.comparator} ${t.value}`;
  const rule = only(thresholds(yes), key);
  return rule && thresholds(question).every((t) => key(t) === key(rule)) ? rule : null;
}
function holds(value: number, t: Threshold): boolean {
  if (t.comparator === 'at_or_above') return value >= t.value;
  if (t.comparator === 'above') return value > t.value;
  return t.comparator === 'at_or_below' ? value <= t.value : value < t.value;
}

type Month = { year: number; month: number };
/** The one month and year the texts name. A full date is not a month. */
const oneMonth = (text: string): Month | null => only(
  [...text.matchAll(new RegExp(`\\b${MONTH},? (\\d{4})\\b`, 'gi'))].map((m) => ({ year: Number(m[2]), month: monthNumber(m[1]) })), (m) => `${m.year}-${m.month}`);
const before = (m: Month, months: number): Month => {
  const index = m.year * 12 + m.month - 1 - months;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
};
const monthName = (m: Month) => `${MONTHS[m.month - 1]} ${m.year}`;

/** A rule about a fall ("decreased 0.2 percent or more") needs the sign turned round, which nothing here does. */
const ABOUT_A_FALL = /\b(?:fell|falls?|declin\w*|decreas\w*|drop\w*|shr[aiu]nk\w*|contract\w*|los[est]\w*)\b/i;
const YEARLY = /\b12[- ]months?\b|\byear\b|\byearly\b|\bannual\w*\b/i;
const MONTHLY = /\bfrom the (?:preceding|previous|prior) month\b|\bmonth[- ]over[- ]month\b|\bmonthly\b/i;

/** The two values the release may print when the exact change lies on a rounding edge (0.01 points either side), else one. */
function roundings(change: number): number[] {
  const tenths = change * 10;
  const edge = Math.abs(Math.abs(tenths) % 1 - 0.5) < 0.1;
  return (edge ? [Math.floor(tenths), Math.ceil(tenths)] : [Math.round(tenths)]).map((t) => (t === 0 ? 0 : t / 10));
}

type Series = { id: string; months: 0 | 1 | 12; as: 'percent' | 'jobs' | 'rate'; name: string };
function blsSeries(question: string, yes: string): Series | null {
  const o = outcomeFromDraft({ question, rule: yes });
  if (o.vintage) return null;
  if (o.indicator === 'unemployment_rate') return { id: 'LNS14000000', months: 0, as: 'rate', name: 'Unemployment rate' };
  if (ABOUT_A_FALL.test(yes) || ABOUT_A_FALL.test(question)) return null;
  const yearly = YEARLY.test(`${question} ${yes}`);
  if (o.indicator === 'nonfarm_payrolls') return yearly ? null : { id: 'CES0000000001', months: 1, as: 'jobs', name: 'Nonfarm payrolls' };
  if (o.indicator !== 'cpi') return null;
  const core = o.measure === 'core';
  const name = `Consumer price index${core ? ' less food and energy' : ''}`;
  // The release gives the monthly change seasonally adjusted and the 12-month change not adjusted.
  if (!yearly && o.adjustment === 'sa') return { id: core ? 'CUSR0000SA0L1E' : 'CUSR0000SA0', months: 1, as: 'percent', name: `${name}, monthly` };
  if (yearly && o.adjustment !== 'sa' && !MONTHLY.test(yes)) return { id: core ? 'CUUR0000SA0L1E' : 'CUUR0000SA0', months: 12, as: 'percent', name: `${name}, 12 months` };
  return null;
}

async function blsFigure(question: string, yes: string): Promise<OfficialReading | null> {
  const series = blsSeries(question, yes);
  const month = oneMonth(`${question} ${yes}`);
  const threshold = oneThreshold(question, yes);
  if (!series || !month || !threshold || (series.as === 'jobs' && Math.abs(threshold.value) < 1_000)) return null;
  const url = `https://data.bls.gov/timeseries/${series.id}`;
  const body = JSON.parse(await getText(`https://api.bls.gov/publicAPI/v1/timeseries/data/${series.id}`) ?? '{}') as {
    status?: string; Results?: { series?: { data?: { year: string; period: string; value: string; latest?: string }[] }[] };
  };
  const data = body.Results?.series?.[0]?.data;
  if (body.status !== 'REQUEST_SUCCEEDED' || !data) throw new Error('The Bureau of Labor Statistics refused the request');
  const index = (m: Month) => m.year * 12 + m.month;
  const at = (m: Month) => data.find((d) => Number(d.year) === m.year && d.period === `M${pad(m.month)}`);
  const latest = data.find((d) => d.latest === 'true');
  const newest = latest ? index({ year: Number(latest.year), month: Number(latest.period.slice(1)) }) : 0;
  if (newest < index(month)) return notYet(url, `The figure for ${monthName(month)}`);
  if (newest > index(month)) return open(url, `A later month is out, so the figure for ${monthName(month)} may have been revised since its release. Read the release itself.`);
  const [now, earlier] = [at(month), at(before(month, series.months))].map((d) => (d && /^\d+(\.\d+)?$/.test(d.value) ? Number(d.value) : null));
  if (now === null || !earlier) return unread(url);
  const values = series.as === 'rate' ? [now] : series.as === 'jobs' ? [Math.round((now - earlier) * 1_000)] : roundings((now / earlier - 1) * 100);
  const answers = new Set(values.map((v) => holds(v, threshold)));
  if (answers.size !== 1) return open(url, `The change is on the edge between ${values.join(' and ')} percent, so its rounding decides. Read the release itself.`);
  const shown = values.length > 1 ? values.join(' or ') : series.as === 'jobs' ? values[0].toLocaleString('en-US') : String(values[0]);
  return {
    answer: answers.has(true) ? 'YES' : 'NO', sourceUrl: url,
    value: `${series.name}, ${monthName(month)}: ${shown}${series.as === 'jobs' ? ' jobs' : ' percent'}${series.months ? ` (${now} against ${earlier})` : ''}`,
    reason: series.as === 'percent' ? 'Computed from the published index of that month and rounded as the release does.' : 'The published figure of that month.',
  };
}

async function beaPrices(question: string, yes: string): Promise<OfficialReading | null> {
  const o = outcomeFromDraft({ question, rule: yes });
  const month = oneMonth(`${question} ${yes}`);
  const threshold = oneThreshold(question, yes);
  const [monthly, yearly] = [MONTHLY.test(yes), YEARLY.test(yes)];
  if (o.indicator !== 'pce' || !/\bprice/i.test(yes) || !month || !threshold || monthly === yearly || ABOUT_A_FALL.test(yes)) return null;
  // Each month's release comes out in the month after it.
  const url = `https://www.bea.gov/news/${before(month, -1).year}/personal-income-and-outlays-${MONTHS[month.month - 1].toLowerCase()}-${month.year}`;
  const page = await getText(url);
  if (page === null) return notYet(url, `The release for ${monthName(month)}`);
  const text = plain(page);
  const change = '(increased|decreased|was unchanged)(?: (\\d+(?:\\.\\d+)?) percent)?';
  const found = new RegExp(`From the ${monthly ? 'preceding month' : 'same month one year ago'}, the PCE price index for ${MONTHS[month.month - 1]} ${change} ?\\. `
    + `Excluding food and energy, the PCE price index ${change}(?: from (?:the preceding month|one year ago))? ?\\.`).exec(text);
  const [verb, size] = found ? (o.measure === 'core' ? [found[3], found[4]] : [found[1], found[2]]) : [];
  if (!verb || (verb === 'was unchanged') === Boolean(size) || !text.includes(`Personal Income and Outlays, ${monthName(month)}`)) return unread(url);
  const value = size ? Number(size) * (verb === 'decreased' ? -1 : 1) : 0;
  return {
    answer: holds(value, threshold) ? 'YES' : 'NO', sourceUrl: url, reason: 'Read from the release of that month.',
    value: `PCE price index${o.measure === 'core' ? ' excluding food and energy' : ''}, ${monthly ? 'monthly' : '12 months'}, ${monthName(month)}: ${value} percent`,
  };
}

/** Null: no fixed rule can read this market. */
export async function readOfficialResult(market: OfficialMarket): Promise<OfficialReading | null> {
  const { kind, sourceUrl } = market;
  const question = (market.question ?? '').replace(/[\u2010-\u2015\u2212]/g, '-');
  const yes = yesClause(market.rule ?? '');
  if (!yes || (kind !== 'event' && kind !== 'word_watch')) return null;
  if (names(sourceUrl, 'federalreserve.gov')) return (kind === 'word_watch' ? fedMinutes : fedStatement)(yes, `${question} ${yes}`);
  if (kind !== 'event') return null;
  if (names(sourceUrl, 'bls.gov')) return blsFigure(question, yes);
  return names(sourceUrl, 'bea.gov') ? beaPrices(question, yes) : null;
}
