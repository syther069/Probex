import { getSql } from '@/lib/db';
import { getNetwork, type NetworkId } from '@/lib/networks';

/**
 * Every unfinished market, for the owner (mainnet plan 6.7). Nothing settles by itself, so this is the owner's list of what
 * to do and what closes next. The rows come from the index, which is only as new as the last "Update site"; their states
 * come from the chain (withLiveStates). A stage only decides which buttons to offer: every action checks the chain again.
 */
export type SettlementStage = 'open' | 'request' | 'awaiting' | 'proposed' | 'finalize' | 'disputed' | 'settled' | 'void';

export type SettlementRow = {
  marketId: string;
  marketAddress: string;
  question: string | null;
  state: string;
  oracleState: string;
  closeTime: number;
  voidAfter: number;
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
};

export const STAGE_TITLE: Record<SettlementStage, string> = {
  void: 'Past the void time',
  awaiting: 'Waiting for a result',
  request: 'Closed, not requested yet',
  disputed: 'Disputed',
  finalize: 'Ready to finalize',
  proposed: 'Proposed, in the dispute window',
  settled: 'Result accepted, waiting to be finalized',
  open: 'Still open, next to close first',
};
export const STAGE_ORDER: readonly SettlementStage[] = ['void', 'finalize', 'awaiting', 'request', 'disputed', 'proposed', 'settled', 'open'];

const CLOSE_TO_VOID_SECONDS = 3 * 86_400;

export function settlementStage(m: Pick<SettlementRow, 'state' | 'oracleState' | 'closeTime' | 'voidAfter' | 'disputeEndsAt'>, nowSec: number): SettlementStage {
  const closed = m.state !== 'OPEN' || nowSec >= m.closeTime;
  if (m.oracleState === 'PROPOSED') return m.disputeEndsAt !== null && nowSec >= m.disputeEndsAt ? 'finalize' : 'proposed';
  if (closed && nowSec >= m.voidAfter) return 'void';
  if (m.oracleState === 'DISPUTED') return 'disputed';
  if (m.oracleState === 'REQUESTED') return 'awaiting';
  if (m.oracleState === 'SETTLED') return 'settled';
  return closed ? 'request' : 'open';
}

export function closeToVoid(m: Pick<SettlementRow, 'voidAfter'>, nowSec: number): boolean {
  return nowSec < m.voidAfter && m.voidAfter - nowSec < CLOSE_TO_VOID_SECONDS;
}

/** Event and word-watch markets can close once their source has reported. A price market reads one price at its scheduled close. */
export const canCloseEarly = (m: Pick<SettlementRow, 'kind' | 'intentId'>) => m.intentId !== null && (m.kind === 'event' || m.kind === 'word_watch');

type Live = Pick<SettlementRow, 'state' | 'oracleState' | 'disputeEndsAt'>;

/** The chain wins over the index: finished markets leave the list. A market the chain read missed keeps its indexed state. */
export function withLiveStates(rows: SettlementRow[], live: Map<string, Live> | null): SettlementRow[] {
  return rows.map((r) => ({ ...r, ...live?.get(r.marketAddress.toLowerCase()) })).filter((r) => r.state === 'OPEN' || r.state === 'CLOSED');
}

const textOrNull = (v: unknown) => (v === null || v === undefined ? null : String(v));

/** Unfinished V2.1 markets (the ones with a trading cutoff; V2 shares their protocol version), as indexed. Soonest void first. */
export async function listSettlementQueue(network: NetworkId): Promise<SettlementRow[]> {
  const chain = getNetwork(network).chainId;
  const rows = await getSql(network)`select m.market_id, m.market_address, m.market_state, m.oracle_state, m.close_time, m.void_after,
        coalesce(x.question, i.question) as question, x.id as intent_id, x.kind, x.source_name, x.source_url, x.rule,
        i.analysis_json -> 'oracle' ->> 'provider' = 'coingecko' as price_market
      from markets_v2 m
      left join markets_index i on i.market_id = m.market_id and i.chain_id = ${chain}
      left join x_intents x on x.chain_id = ${chain} and x.status = 'published' and lower(x.published_market_id) = lower(m.market_id)
      where m.chain_id = ${chain} and (to_jsonb(m.*) ->> 'trading_cutoff') is not null and m.market_state in ('OPEN', 'CLOSED')
      order by m.void_after, m.market_id limit 200`;
  return rows.map((r) => ({
    marketId: String(r.market_id), marketAddress: String(r.market_address), question: textOrNull(r.question),
    state: String(r.market_state), oracleState: String(r.oracle_state), closeTime: Number(r.close_time), voidAfter: Number(r.void_after),
    intentId: textOrNull(r.intent_id), kind: textOrNull(r.kind), sourceName: textOrNull(r.source_name), sourceUrl: textOrNull(r.source_url), rule: textOrNull(r.rule),
    priceMarket: r.price_market === true, disputeEndsAt: null,
  }));
}
