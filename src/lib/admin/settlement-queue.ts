import { getSql } from '@/lib/db';
import { getNetwork, type NetworkId } from '@/lib/networks';
import { proposalDeadline, type ProposeChoice } from '@/lib/x-intents-settle';

/**
 * Every unfinished market, for the owner (mainnet plan 6.7). Nothing settles by itself, so this is the owner's list of what
 * to do and what closes next. The rows come from the index, which is only as new as the last "Update site"; their states
 * come from the chain (withLiveStates). A stage only decides which buttons to offer: every action checks the chain again.
 */
export type SettlementStage = 'open' | 'request' | 'awaiting' | 'late' | 'proposed' | 'finalize' | 'disputed' | 'settled' | 'void';

export type SettlementRow = {
  marketId: string;
  marketAddress: string;
  question: string | null;
  state: string;
  oracleState: string;
  closeTime: number;
  voidAfter: number;
  /** The dispute window in seconds, fixed when the market was created: 2 hours for a price, 24 hours for an event. */
  liveness: number;
  /** The X Intent behind the market. Null for generated and mirrored markets. */
  intentId: string | null;
  kind: string | null;
  sourceName: string | null;
  sourceUrl: string | null;
  rule: string | null;
  /** The closing price decides it. */
  priceMarket: boolean;
  /** When a proposed result can be finalized, in seconds. Null until the chain was read. */
  disputeEndsAt: number | null;
  /** The result proposed on chain. Null when there is none, or until the chain was read. */
  proposed: ProposeChoice | null;
};

export const STAGE_TITLE: Record<SettlementStage, string> = {
  void: 'Past the void time',
  awaiting: 'Waiting for a result',
  request: 'Closed, waiting for a result',
  late: 'Too late for a result',
  disputed: 'Disputed',
  finalize: 'Ready to finalize',
  proposed: 'In the dispute window',
  settled: 'Result accepted',
  open: 'Open',
};

type Timed = Pick<SettlementRow, 'state' | 'oracleState' | 'closeTime' | 'voidAfter' | 'liveness' | 'disputeEndsAt'>;

/** The last second a result can be proposed. After it the oracle refuses, and the market can only be voided. */
export const proposeBy = (m: Pick<SettlementRow, 'voidAfter' | 'liveness'>): number => Number(proposalDeadline(BigInt(m.voidAfter), BigInt(m.liveness)));

export function settlementStage(m: Timed, nowSec: number): SettlementStage {
  const closed = m.state !== 'OPEN' || nowSec >= m.closeTime;
  if (m.oracleState === 'PROPOSED') return m.disputeEndsAt !== null && nowSec >= m.disputeEndsAt ? 'finalize' : 'proposed';
  if (closed && nowSec >= m.voidAfter) return 'void';
  if (m.oracleState === 'DISPUTED') return 'disputed';
  if (m.oracleState === 'SETTLED') return 'settled';
  if (!closed) return 'open';
  if (nowSec > proposeBy(m)) return 'late';
  return m.oracleState === 'REQUESTED' ? 'awaiting' : 'request';
}

const hours = (seconds: number) => `${Math.round(seconds / 3_600)} hours`;

/** `changesStage`: at that moment the market has another next step. */
export type StageTime = { text: string; at: number; changesStage: boolean };

/** What happens next to a market and when, in the order the owner needs it. */
export function stageTimes(m: Timed, stage: SettlementStage, nowSec: number): StageTime[] {
  if (stage === 'open') return [{ text: 'Closes', at: m.closeTime, changesStage: true }];
  if (stage === 'request' || stage === 'awaiting') {
    return [
      { text: 'Propose before', at: proposeBy(m), changesStage: true },
      { text: `Final ${hours(m.liveness)} after you propose, so at the earliest`, at: nowSec + m.liveness, changesStage: false },
      { text: 'Voids without a result', at: m.voidAfter, changesStage: false },
    ];
  }
  if (stage === 'proposed') return m.disputeEndsAt === null ? [] : [{ text: 'Can be finalized', at: m.disputeEndsAt, changesStage: true }];
  if (stage === 'late' || stage === 'disputed') return [{ text: 'Can be voided', at: m.voidAfter, changesStage: true }];
  return [];
}

const DAY = 86_400;
type Staged = { market: SettlementRow; stage: SettlementStage };

/** Sorting keys for the first group: a deadline within a day can be missed for good, the others only keep people waiting. */
function urgency({ market, stage }: Staged, nowSec: number): number {
  if (stage === 'finalize') return 1;
  if (stage === 'void') return 2;
  return proposeBy(market) - nowSec < DAY ? 0 : 3;
}
const nextTime = ({ market, stage }: Staged) => (
  stage === 'request' || stage === 'awaiting' ? proposeBy(market) : stage === 'open' ? market.closeTime : stage === 'proposed' ? market.disputeEndsAt ?? 0 : market.voidAfter);

/** The queue as the owner works through it: what needs a click, what only needs time, and what is still open. */
export function groupQueue(rows: SettlementRow[], nowSec: number): { title: string; rows: Staged[] }[] {
  const staged = rows.map((market) => ({ market, stage: settlementStage(market, nowSec) }));
  const byTime = (a: Staged, b: Staged) => nextTime(a) - nextTime(b);
  const needsOwner = ({ stage }: Staged) => stage === 'request' || stage === 'awaiting' || stage === 'finalize' || stage === 'void';
  return [
    { title: 'Needs you now', rows: staged.filter(needsOwner).sort((a, b) => urgency(a, nowSec) - urgency(b, nowSec) || byTime(a, b)) },
    { title: 'Waiting, nothing to do yet', rows: staged.filter((r) => !needsOwner(r) && r.stage !== 'open').sort(byTime) },
    { title: 'Still open, next to close first', rows: staged.filter((r) => r.stage === 'open').sort(byTime) },
  ].filter((g) => g.rows.length > 0);
}

/** Event and word-watch markets can close once their source has reported. A price market reads one price at its scheduled close. */
export const canCloseEarly = (m: Pick<SettlementRow, 'kind' | 'intentId'>) => m.intentId !== null && (m.kind === 'event' || m.kind === 'word_watch');

type Live = Pick<SettlementRow, 'state' | 'oracleState' | 'disputeEndsAt' | 'proposed'>;

/** The chain wins over the index: finished markets leave the list. A market the chain read missed keeps its indexed state. */
export function withLiveStates(rows: SettlementRow[], live: Map<string, Live> | null): SettlementRow[] {
  return rows.map((r) => ({ ...r, ...live?.get(r.marketAddress.toLowerCase()) })).filter((r) => !isFinished(r.state));
}

const isFinished = (state: string) => state !== 'OPEN' && state !== 'CLOSED';

/** How many of the listed markets the public pages show in an older state than the chain. Reaching the close time alone does not count: the pages know the time. */
export function siteBehind(rows: SettlementRow[], live: Map<string, Live> | null): { finished: number; moved: number } {
  const now = rows.flatMap((r) => { const l = live?.get(r.marketAddress.toLowerCase()); return l ? [{ r, l }] : []; });
  const finished = now.filter(({ l }) => isFinished(l.state)).length;
  return { finished, moved: now.filter(({ r, l }) => !isFinished(l.state) && r.oracleState !== l.oracleState).length };
}

const textOrNull = (v: unknown) => (v === null || v === undefined ? null : String(v));

/** Unfinished V2.1 markets (the ones with a trading cutoff; V2 shares their protocol version), as indexed. Soonest void first. */
export async function listSettlementQueue(network: NetworkId): Promise<SettlementRow[]> {
  const chain = getNetwork(network).chainId;
  const rows = await getSql(network)`select m.market_id, m.market_address, m.market_state, m.oracle_state, m.close_time, m.void_after, m.liveness,
        coalesce(x.question, i.question) as question, x.id as intent_id, x.kind, x.source_name, x.source_url, x.rule,
        i.analysis_json -> 'oracle' ->> 'provider' = 'coingecko' as price_market
      from markets_v2 m
      left join markets_index i on i.market_id = m.market_id and i.chain_id = ${chain}
      left join x_intents x on x.chain_id = ${chain} and x.status = 'published' and lower(x.published_market_id) = lower(m.market_id)
      where m.chain_id = ${chain} and (to_jsonb(m.*) ->> 'trading_cutoff') is not null and m.market_state in ('OPEN', 'CLOSED')
      order by m.void_after, m.market_id limit 200`;
  return rows.map((r) => ({
    marketId: String(r.market_id), marketAddress: String(r.market_address), question: textOrNull(r.question),
    state: String(r.market_state), oracleState: String(r.oracle_state), closeTime: Number(r.close_time), voidAfter: Number(r.void_after), liveness: Number(r.liveness),
    intentId: textOrNull(r.intent_id), kind: textOrNull(r.kind), sourceName: textOrNull(r.source_name), sourceUrl: textOrNull(r.source_url), rule: textOrNull(r.rule),
    priceMarket: r.price_market === true, disputeEndsAt: null, proposed: null,
  }));
}

/** The kind and the named source of a published X Intent market. Null for any other market. */
export async function marketSource(network: NetworkId, marketId: string): Promise<{ kind: string; sourceUrl: string } | null> {
  const [row] = await getSql(network)`select kind, source_url from x_intents
      where chain_id = ${getNetwork(network).chainId} and status = 'published' and lower(published_market_id) = lower(${marketId}) limit 1`;
  return row ? { kind: String(row.kind), sourceUrl: String(row.source_url) } : null;
}
