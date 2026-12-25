import { readOfficialResult } from './official-result';
import { priceResult } from './price-result';
import type { SettlementRow } from './settlement-queue';

/**
 * What the sources say about a closed market, shown beside it so the owner can compare and confirm. It only reads: no
 * database write, no transaction, no key and no settlement switch. An answer is given only when a fixed rule reads it from
 * the market's own source; everything else is "cannot tell". No AI is asked.
 */
export type SuggestionLine = { label: string; text: string; url: string | null };
export type Suggestion = {
  answer: 'YES' | 'NO' | null;
  /** Which server-side reading the button uses. Null: the owner chooses by hand. */
  via: 'price' | 'source' | null;
  reason: string;
  lines: SuggestionLine[];
  readAt: string;
};

const KEEP_ANSWER_SECONDS = 600;
const KEEP_OPEN_SECONDS = 60;
/** The console refreshes after every action, and the sources need not be asked again each time. An action never uses this. */
const cache = new Map<string, { until: number; value: Promise<Suggestion> }>();
export const forgetSuggestions = () => cache.clear();

const usd = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 8 })}`;
const utc = (seconds: number) => `${new Date(seconds * 1000).toISOString().slice(0, 19).replace('T', ' ')} UTC`;
const sentence = (text: string) => `${text[0].toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? '' : '.'}`;

async function read(market: SettlementRow, now: number): Promise<Omit<Suggestion, 'readAt'>> {
  if (market.priceMarket) {
    const price = await priceResult(market.marketId, market.closeTime, now);
    if (!price) return { answer: null, via: null, reason: 'The price rule of this market could not be read.', lines: [] };
    const at = (r: { price: number; observedAt: number } | null) => (r ? `${usd(r.price)} at ${utc(r.observedAt)}` : 'not read');
    const answer = price.decision.action === 'propose' && price.decision.questionResult !== 'UNDETERMINED' ? price.decision.questionResult : null;
    return {
      answer, via: answer ? 'price' : null, reason: answer ? 'CoinGecko and Coinbase agree.' : sentence(price.decision.reason),
      lines: [
        { label: 'Target', text: `${price.symbol} at or above ${usd(price.targetPrice)}`, url: null },
        { label: 'CoinGecko at close', text: at(price.observation), url: price.sourceUrl },
        { label: 'Coinbase at close', text: at(price.second), url: price.second?.sourceUrl ?? null },
      ],
    };
  }
  const found = await readOfficialResult(market);
  if (!found) return { answer: null, via: null, reason: 'Read the source and choose.', lines: [] };
  return {
    answer: found.answer, via: found.answer ? 'source' : null, reason: found.reason,
    lines: [{ label: 'Official source', text: found.value ?? 'nothing read', url: found.sourceUrl }],
  };
}

export function suggestResult(market: SettlementRow, now: number): Promise<Suggestion> {
  const kept = cache.get(market.marketId);
  if (kept && now < kept.until) return kept.value;
  const entry = { until: now + KEEP_ANSWER_SECONDS, value: null as unknown as Promise<Suggestion> };
  entry.value = read(market, now).catch((error) => {
    console.error('A suggested result could not be read:', error instanceof Error ? error.message : String(error));
    return { answer: null, via: null, reason: 'The source could not be read. Try again in a minute, or read it yourself and choose.', lines: [] };
  }).then((found) => {
    if (!found.answer) entry.until = now + KEEP_OPEN_SECONDS;
    return { ...found, readAt: new Date(now * 1000).toISOString() };
  });
  cache.set(market.marketId, entry);
  return entry.value;
}
