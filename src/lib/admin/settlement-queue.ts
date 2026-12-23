import { getSql } from '@/lib/db';
import { getNetwork, type NetworkId } from '@/lib/networks';

/**
 * Markets that need the owner, from the index (mainnet plan 6.7). The index can be a few minutes behind, so a stage only
 * decides which buttons to offer: every action reads the chain again before it does anything.
 */
export type SettlementStage = 'open' | 'request' | 'awaiting' | 'proposed' | 'disputed' | 'settled' | 'void';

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
};

export const STAGE_TITLE: Record<SettlementStage, string> = {
  void: 'Past the void time',
  awaiting: 'Waiting for a result',
  request: 'Closed, not requested yet',
  disputed: 'Disputed',
  proposed: 'Proposed, in the challenge window',
  settled: 'Result accepted, waiting to be finalized',
  open: 'Open event markets',
};
export const STAGE_ORDER: readonly SettlementStage[] = ['void', 'awaiting', 'request', 'disputed', 'proposed', 'settled', 'open'];

const CLOSE_TO_VOID_SECONDS = 3 * 86_400;

export function settlementStage(m: Pick<SettlementRow, 'state' | 'oracleState' | 'closeTime' | 'voidAfter'>, nowSec: number): SettlementStage {
  const closed = m.state !== 'OPEN' || nowSec >= m.closeTime;
  if (m.oracleState === 'PROPOSED') return 'proposed';
  if (closed && nowSec >= m.voidAfter) return 'void';
  if (m.oracleState === 'DISPUTED') return 'disputed';
  if (m.oracleState === 'REQUESTED') return 'awaiting';
  if (m.oracleState === 'SETTLED') return 'settled';
  return closed ? 'request' : 'open';
}

export function closeToVoid(m: Pick<SettlementRow, 'voidAfter'>, nowSec: number): boolean {
  return nowSec < m.voidAfter && m.voidAfter - nowSec < CLOSE_TO_VOID_SECONDS;
}

/** Event and word-watch markets settle by hand. Price markets settle by themselves; mirrored markets use the runbook. */
export const settlesByHand = (m: Pick<SettlementRow, 'kind'>) => m.kind === 'event' || m.kind === 'word_watch';

const textOrNull = (v: unknown) => (v === null || v === undefined ? null : String(v));

/** Unfinished V2.1 markets (the ones with a trading cutoff; V2 shares their protocol version) past their close, plus open event markets (they can be closed early). Soonest void first. */
export async function listSettlementQueue(network: NetworkId, nowSec: number): Promise<SettlementRow[]> {
  const chain = getNetwork(network).chainId;
  const rows = await getSql(network)`select m.market_id, m.market_address, m.market_state, m.oracle_state, m.close_time, m.void_after,
        coalesce(x.question, i.question) as question, x.id as intent_id, x.kind, x.source_name, x.source_url, x.rule
      from markets_v2 m
      left join markets_index i on i.market_id = m.market_id and i.chain_id = ${chain}
      left join x_intents x on x.chain_id = ${chain} and x.status = 'published' and lower(x.published_market_id) = lower(m.market_id)
      where m.chain_id = ${chain} and (to_jsonb(m.*) ->> 'trading_cutoff') is not null and m.market_state in ('OPEN', 'CLOSED')
        and (m.market_state = 'CLOSED' or m.close_time <= ${nowSec} or x.kind in ('event', 'word_watch'))
      order by m.void_after, m.market_id limit 200`;
  return rows.map((r) => ({
    marketId: String(r.market_id), marketAddress: String(r.market_address), question: textOrNull(r.question),
    state: String(r.market_state), oracleState: String(r.oracle_state), closeTime: Number(r.close_time), voidAfter: Number(r.void_after),
    intentId: textOrNull(r.intent_id), kind: textOrNull(r.kind), sourceName: textOrNull(r.source_name), sourceUrl: textOrNull(r.source_url), rule: textOrNull(r.rule),
  }));
}
