/**
 * The numbers of the Analytics page on mainnet, in the shape its parts read (lib/analytics.ts). The Rust server counts them from
 * the events on Arc and checks them against the contract. Unknown is null, never zero. Pure.
 */
import { aiReading, everyDay, isRight, scoreOf, type Analytics, type AnalyticsInput, type MarketResult, type Score } from '@/lib/analytics';
import { MARKET_CATEGORIES, marketTopic } from '@/lib/market-categories';
import { median } from '@/lib/signal-intelligence/forecast-summary';
import { unusedMarket } from './listed';
import type { ExchangeMarket, ExchangeNumbers } from './types';

const NEXT_MARKETS = 5;
const usdc = (raw: bigint) => Number(raw) / 1e6;
const RESULT = { yes: 'YES', no: 'NO', cancelled: 'CANCELLED' } as const;

export type ExchangeAnalytics = {
  analytics: Analytics;
  fees: bigint | null;
  /** The contract's USDC. `missing` is what it holds too little, to the unit. */
  held: (NonNullable<ExchangeNumbers['money']> & { missing: bigint }) | null;
  otherMarkets: number;
  /** Arc's time of the numbers. */
  now: number;
};

type Status = 'open' | 'waiting' | 'resolved' | 'cancelled' | 'unused';

function statusOf(m: ExchangeMarket, now: number): Status {
  if (m.status === 'final') return m.outcome === 'cancelled' ? 'cancelled' : 'resolved';
  if (unusedMarket(m, now)) return 'unused';
  return m.status !== 'settling' && now < m.tradingEnds ? 'open' : 'waiting';
}

/** What the AI said before trading ended, and whether it was right. Null without a forecast and for a market without a YES or NO. */
function aiOf(m: ExchangeMarket, forecasts: AnalyticsInput['forecasts']): MarketResult['ai'] {
  if (m.status !== 'final' || !m.outcome || m.outcome === 'cancelled') return null;
  const ai = aiReading((forecasts ?? []).filter((f) => f.marketId === m.id), m.tradingEnds);
  return ai && { ...ai, right: isRight(ai.yes, RESULT[m.outcome]) };
}
export const aiRecordOf = (markets: ExchangeMarket[], forecasts: NonNullable<AnalyticsInput['forecasts']>): Score => scoreOf(markets.map((m) => aiOf(m, forecasts)));

/** `forecasts`: every stored forecast of these markets, null when they could not be read. */
export function buildExchangeAnalytics(numbers: ExchangeNumbers, forecasts: AnalyticsInput['forecasts'] = null): ExchangeAnalytics {
  const { trading, money, settlements, now } = numbers;
  const known = new Map(numbers.markets.map((m) => [m.id, m]));
  const only = (wanted: Status) => numbers.markets.filter((m) => statusOf(m, now) === wanted);
  const traded = new Map(trading?.markets.map((t) => [t.id, t]));

  const results = [...only('resolved'), ...only('cancelled')].map((m): MarketResult => {
    const own = settlements?.find((s) => s.market === m.id);
    const result = RESULT[m.outcome ?? 'cancelled'];
    const finalAt = own?.result?.at ?? null;
    // The contract takes no match after trading ended, so the last one is the last price before it.
    const yes = m.lastMatch && result !== 'CANCELLED' ? m.lastMatch.yesCents / 100 : null;
    return {
      marketId: m.id, question: m.question, result, sourceName: m.sourceName, sourceUrl: m.sourceUrl, rule: m.rule, observed: null,
      closedAt: m.closeTime, finalAt, secondsToFinal: finalAt === null ? null : finalAt - m.closeTime, disputeSeconds: m.disputeWindow,
      disputed: own ? own.disputed !== null : null, proposal: own && (own.proposed && { result: RESULT[own.proposed.outcome], at: own.proposed.at }),
      proposedTx: own?.proposed?.tx ?? null, finalTx: own?.result?.tx ?? null,
      x: null, ai: aiOf(m, forecasts), market: yes === null || result === 'CANCELLED' ? null : { yes, right: isRight(yes, result), trades: traded.get(m.id)?.matches ?? 0 },
    };
  }).sort((a, b) => (b.finalAt ?? b.closedAt) - (a.finalAt ?? a.closedAt));
  const ended = results.filter((r) => r.result !== 'CANCELLED');
  const waits = results.flatMap((r) => (r.secondsToFinal === null ? [] : [r.secondsToFinal]));

  const topicOf = (m: ExchangeMarket) => MARKET_CATEGORIES.find((c) => c.key === marketTopic(m.category))!;
  const open = only('open');
  const topics = MARKET_CATEGORIES.map((c) => ({ ...c, count: open.filter((m) => topicOf(m).key === c.key).length })).filter((t) => t.count > 0)
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const list = (rows: ExchangeMarket[]) => [...rows].sort((a, b) => a.closeTime - b.closeTime)
    .map((m) => ({ marketId: m.id, question: m.question, topic: topicOf(m).label, label: null, closeTime: m.closeTime }));
  const count = (status: Status) => only(status).length;

  return {
    analytics: {
      indexed: null,
      markets: { total: numbers.markets.length, open: open.length, waiting: count('waiting'), resolved: count('resolved'), cancelled: count('cancelled'), unused: count('unused'), fromX: 0, picks: 0 },
      trading: trading && {
        usdc: usdc(trading.volume), trades: trading.matches, wallets: trading.wallets, marketsTraded: trading.markets.length + trading.otherMarkets,
        byMarket: trading.markets.map((t) => ({ marketId: t.id, question: known.get(t.id)?.question ?? '', usdc: usdc(t.volume), trades: t.matches, wallets: t.wallets })),
        byDay: everyDay(trading.days.map((d) => ({ day: new Date(d.day * 1000).toISOString().slice(0, 10), usdc: usdc(d.volume), trades: d.matches })), new Date(now * 1000).toISOString().slice(0, 10)),
      },
      startingLiquidity: null, money: null, results, medianSecondsToFinal: waits.length ? median(waits) : null,
      record: {
        x: scoreOf([]), ai: forecasts && scoreOf(ended.map((r) => r.ai)), allThree: 0, results: ended.length,
        market: trading && ended.every((r) => r.market) ? scoreOf(ended.map((r) => r.market)) : null,
      },
      live: { topics, next: list(open).slice(0, NEXT_MARKETS), waiting: list(only('waiting')) },
      olderPools: null,
    },
    fees: trading && trading.fees, held: money && { ...money, missing: money.owed > money.held ? money.owed - money.held : 0n }, otherMarkets: trading?.otherMarkets ?? 0, now,
  };
}
