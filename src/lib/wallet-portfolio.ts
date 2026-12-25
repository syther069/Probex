/**
 * Everything one wallet did and holds on a V2.1 network: the positions, and the history of every market it traded. Used by
 * GET /api/portfolio/v2_1, and by any server page that shows a wallet's record.
 *
 * - What the wallet holds, and every market's result, are read from Arc on each request, all markets in one call. The index
 *   moves only when the owner presses "Update site", so it is never trusted for these, and a claim is offered only on what
 *   the chain said just now.
 * - What the wallet paid and got back comes from the stored trades (saved at once by POST /api/trades, or by the indexer).
 * - Trades that are not stored yet are read from their receipts: the ones the browser names, and, when the stored tokens do
 *   not add up to the tokens on chain, the ones found in the newest token transfers. `unsaved` lists them, so the browser
 *   can have them saved.
 */
import { unstable_cache } from 'next/cache';
import { parseAbiItem, type Abi, type Address, type Hash, type PublicClient } from 'viem';
import {
  ARCSIGNAL_MARKET_V2_1_ABI, OUTCOME_TOKEN_V2_1_ABI, PREDICTION_MARKET_AMM_V2_1_ABI, SETTLEMENT_ORACLE_V2_1_ABI,
} from './contracts-v2_1';
import { factsOf, type MarketFacts } from './market-facts';
import { indexTarget } from './market-index-targets';
import { v2PoolUnfunded } from './market-insight';
import type { MarketScope } from './market-scope';
import type { NetworkId } from './networks';
import { networkClient, PIECE_BLOCKS } from './router-trades';
import { buildHistory, DUST, type HistoryEntry, type WalletEvent, type WalletTransfer } from './trade-history';
import { readTrade, type TradeRecord } from './trade-records';
import { v2IndexSyncIds, V2_MARKET_STATES, V2_ORACLE_STATES, V2_OUTCOMES } from './v2-indexer-helpers';
import { toSerializableV2Markets } from './v2-market-adapter';
import { getV2_1Markets, getV2Market, type V2MarketRecord } from './v2-repository';
import { buildPosition, netHoldings, settlementStage, yesPriceMicro, type PortfolioPosition } from './v2_1-portfolio';

export type WalletHistoryEntry = HistoryEntry & { facts: MarketFacts };
export type WalletPortfolio = {
  /** 'index': Arc could not be read, so the tokens are the stored ones and no claim is offered. */
  source: 'arc-chain' | 'index';
  /** False when some markets could not be read, so a position may be missing. */
  complete: boolean;
  positions: PortfolioPosition[];
  /** Newest activity first. */
  history: WalletHistoryEntry[];
  /** Trades shown here that are not stored yet. */
  unsaved: Hash[];
};

const MARKET_CAP = 300;
/** Rows of one wallet. Beyond this the oldest are left out, and the amounts they belong to are shown as unknown. */
const ROW_CAP = 5_000;
/** Calls in one request to Arc: about 800, well under its size and gas limits. */
const MULTICALL_BYTES = 30_000;
const CHAIN_TRIES = 4;
/** Arc's public RPC takes about 8 log queries at once. 6 pieces are the last 8 hours. */
const GAP_PIECES = 6n;
const GAP_TRADES = 10;
/** Block times read in one request; older ones stay unknown until the next visit. */
const TIMES_AT_ONCE = 100;

const MULTICALL3 = '0xca11bde05977b3631167028862be2a173976ca11' as const;
const BLOCK_NUMBER_ABI = [{ type: 'function', name: 'getBlockNumber', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] }] as const;
const TRANSFER = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)');

type Wait = (ms: number) => Promise<unknown>;
type Live = { yes: bigint; no: bigint; record: V2MarketRecord; reserves: { yes: bigint; no: bigint } | null };
type Read = { status: 'success' | 'failure'; result?: unknown };
type Row = Record<string, unknown>;

/** Per market: the two balances, five facts and the pool. */
const CALLS = 8;

async function readChain(client: PublicClient, records: V2MarketRecord[], wallet: Address, atLeast: bigint, wait: Wait) {
  const contracts = [
    { address: MULTICALL3, abi: BLOCK_NUMBER_ABI as unknown as Abi, functionName: 'getBlockNumber', args: [] as unknown[] },
    ...records.flatMap((m) => [
      ...[m.yesTokenAddress, m.noTokenAddress].map((token) => ({ address: token as Address, abi: OUTCOME_TOKEN_V2_1_ABI as Abi, functionName: 'balanceOf', args: [wallet] as unknown[] })),
      ...['marketState', 'oracleState', 'outcome', 'closedEarlyAt', 'oracleRequestKey'].map((functionName) => ({ address: m.marketAddress as Address, abi: ARCSIGNAL_MARKET_V2_1_ABI as Abi, functionName, args: [] as unknown[] })),
      { address: m.ammAddress as Address, abi: PREDICTION_MARKET_AMM_V2_1_ABI as Abi, functionName: 'reserves', args: [] as unknown[] },
    ]),
  ];
  let reads: Read[] = [];
  let block = 0n;
  for (let attempt = 0; attempt < CHAIN_TRIES; attempt++) {
    reads = await client.multicall({ allowFailure: true, batchSize: MULTICALL_BYTES, contracts } as Parameters<PublicClient['multicall']>[0]) as Read[];
    if (reads[0]?.status !== 'success') throw new Error('Arc could not be read');
    block = reads[0].result as bigint;
    // A node that lags would show the balance from before the wallet's newest trade.
    if (block >= atLeast) break;
    if (attempt < CHAIN_TRIES - 1) await wait(400);
  }

  const live = new Map<string, Live>();
  let failed = 0;
  records.forEach((stored, index) => {
    const [yes, no, state, oracle, outcome, early, key, pool] = reads.slice(1 + index * CALLS, 1 + (index + 1) * CALLS);
    if ([yes, no, state, oracle, outcome].some((read) => read?.status !== 'success')) { failed += 1; return; }
    live.set(stored.marketId, {
      yes: yes.result as bigint, no: no.result as bigint,
      record: {
        ...stored,
        marketState: V2_MARKET_STATES[Number(state.result)] ?? stored.marketState,
        oracleState: V2_ORACLE_STATES[Number(oracle.result)] ?? stored.oracleState,
        outcome: V2_OUTCOMES[Number(outcome.result)] ?? null,
        closedEarlyAt: early.status === 'success' ? Number(early.result) || null : stored.closedEarlyAt,
        oracleRequestKey: key.status === 'success' ? String(key.result) : stored.oracleRequestKey,
      },
      reserves: pool.status === 'success' ? { yes: (pool.result as readonly [bigint, bigint])[0], no: (pool.result as readonly [bigint, bigint])[1] } : null,
    });
  });
  if (records.length > 0 && failed === records.length) throw new Error('Arc could not be read');
  return { live, block, failed };
}

/** proposedAt + dispute window, for held markets whose result is proposed. */
async function disputeDeadlines(client: PublicClient, markets: V2MarketRecord[]): Promise<Map<string, number>> {
  const proposed = markets.filter((m) => m.oracleState === 'PROPOSED' && m.oracleRequestKey);
  if (proposed.length === 0) return new Map();
  const reads = await client.multicall({
    allowFailure: true,
    contracts: proposed.map((m) => ({ address: m.oracleAdapterAddress as Address, abi: SETTLEMENT_ORACLE_V2_1_ABI as Abi, functionName: 'getRequest', args: [m.oracleRequestKey] })),
  } as Parameters<PublicClient['multicall']>[0]).catch(() => []) as Read[];
  return new Map(proposed.flatMap((m, index) => {
    const read = reads[index];
    if (read?.status !== 'success') return [];
    const { proposedAt, liveness } = read.result as { proposedAt: bigint; liveness: bigint };
    return [[m.marketId, Number(proposedAt + liveness)] as const];
  }));
}

/** A block's time never changes, so it is kept for every visitor. */
const blockTime = unstable_cache(
  async (network: NetworkId, _chainId: number, block: number) => Number((await networkClient(network, { batch: true }).getBlock({ blockNumber: BigInt(block) })).timestamp),
  ['arc-block-time'], { revalidate: false },
);

async function blockTimes(scope: MarketScope, blocks: Iterable<number>, known: Map<number, number>): Promise<Map<number, number>> {
  const times = new Map(known);
  const missing = [...new Set(blocks)].filter((block) => !times.has(block)).sort((a, b) => b - a).slice(0, TIMES_AT_ONCE);
  await Promise.all(missing.map(async (block) => {
    const at = await blockTime(scope.network, scope.chainId, block).catch(() => null);
    if (at !== null) times.set(block, at);
  }));
  return times;
}

/** Token transfers of this wallet in the blocks after the index, for the markets whose stored tokens do not add up. */
async function newestTransfers(client: PublicClient, markets: V2MarketRecord[], wallet: string, after: number, head: bigint): Promise<WalletTransfer[]> {
  const address = markets.flatMap((m) => [m.yesTokenAddress, m.noTokenAddress] as Address[]).slice(0, 20);
  const pieces: { fromBlock: bigint; toBlock: bigint }[] = [];
  for (let toBlock = head; toBlock > BigInt(after) && BigInt(pieces.length) < GAP_PIECES; toBlock -= PIECE_BLOCKS) {
    const start = toBlock - PIECE_BLOCKS + 1n;
    pieces.push({ fromBlock: start > BigInt(after) ? start : BigInt(after) + 1n, toBlock });
  }
  const logs = (await Promise.all(pieces.map((piece) => client.getLogs({ address, event: TRANSFER, strict: true, ...piece })))).flat();
  return logs.filter((log) => [log.args.from, log.args.to].some((side) => side.toLowerCase() === wallet)).map((log) => ({
    token: log.address, from: log.args.from, to: log.args.to, amount: log.args.value, hash: log.transactionHash, logIndex: Number(log.logIndex), block: Number(log.blockNumber),
  }));
}

const rowsOf = (record: TradeRecord) => ({
  events: record.events.map((e): WalletEvent => ({ eventName: e.eventName, payload: JSON.parse(e.payload), hash: e.transactionHash, logIndex: e.logIndex, block: Number(e.blockNumber) })),
  transfers: record.transfers.map((t): WalletTransfer => ({ token: t.tokenAddress, from: t.from, to: t.to, amount: t.amount, hash: t.transactionHash, logIndex: t.logIndex, block: Number(t.blockNumber) })),
});

export async function loadWalletPortfolio(
  scope: MarketScope, address: string, options: { hashes?: Hash[]; wait?: Wait; nowSec?: number } = {},
): Promise<WalletPortfolio> {
  const { hashes = [], wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), nowSec = Math.floor(Date.now() / 1000) } = options;
  const sql = scope.sql();
  const client = networkClient(scope.network);
  const chainId = BigInt(scope.chainId);
  const wallet = address.toLowerCase();
  const target = indexTarget(scope.network);
  // Two tries: a hash that never reached Arc must not hold up every visit.
  const receiptOf = (hash: Hash) => (target ? readTrade(client, target, hash, { tries: 2 }).catch(() => null) : null);

  const [newest, eventRows, transferRows, sync, named] = await Promise.all([
    getV2_1Markets(scope, MARKET_CAP),
    sql`
      select event_name, payload, transaction_hash, log_index, block_number from indexed_events_v2
      where chain_id = ${chainId} and event_name in ('Bought', 'Sold', 'PairsRedeemed', 'WinningsRedeemed', 'VoidRedemption')
        and (lower(payload->>'recipient') = ${wallet} or lower(payload->>'seller') = ${wallet} or lower(payload->>'account') = ${wallet})
      order by block_number desc limit ${ROW_CAP}
    `,
    sql`
      select market_id, token_address, from_address, to_address, amount, transaction_hash, log_index, block_number from outcome_transfers_v2
      where chain_id = ${chainId} and (lower(from_address) = ${wallet} or lower(to_address) = ${wallet})
      order by block_number desc limit ${ROW_CAP}
    `,
    sql`select last_block from sync_state where id = ${v2IndexSyncIds(chainId).v2_1} limit 1`,
    Promise.all(hashes.map(receiptOf)),
  ]);

  const events = (eventRows as Row[]).map((row): WalletEvent => ({
    eventName: String(row.event_name), payload: row.payload, hash: String(row.transaction_hash), logIndex: Number(row.log_index), block: Number(row.block_number),
  }));
  const transfers = (transferRows as Row[]).map((row): WalletTransfer => ({
    token: String(row.token_address), from: String(row.from_address), to: String(row.to_address), amount: String(row.amount),
    hash: String(row.transaction_hash), logIndex: Number(row.log_index), block: Number(row.block_number),
  }));
  const stored = new Set([...events, ...transfers].map((row) => row.hash.toLowerCase()));
  const times = new Map<number, number>();
  const unsaved = new Set<Hash>();
  const add = (record: TradeRecord) => {
    if (record.at !== null) times.set(Number(record.blockNumber), record.at);
    if (stored.has(record.hash.toLowerCase())) return;
    const rows = rowsOf(record);
    events.push(...rows.events);
    transfers.push(...rows.transfers);
    unsaved.add(record.hash);
  };
  for (const reading of named) if (reading?.status === 'ok') add(reading.record);

  // Markets this wallet traded are always read, however old: a claim never expires.
  const listed = new Set(newest.map((m) => m.marketId));
  const traded = new Set((transferRows as Row[]).map((row) => String(row.market_id)));
  const older = await Promise.all([...traded].filter((id) => !listed.has(id)).map((id) => getV2Market(scope, id)));
  const records = [...newest, ...older.filter((m): m is V2MarketRecord => m !== null && m.tradingCutoff !== null)];

  const newestRow = Math.max(0, ...events.map((e) => e.block), ...transfers.map((t) => t.block));
  const chain = await readChain(client, records, address as Address, BigInt(newestRow), wait).catch((error: unknown) => {
    console.error('Portfolio chain read failed:', error instanceof Error ? error.name : 'unknown');
    return null;
  });

  const heldIn = (m: V2MarketRecord) => {
    const live = chain?.live.get(m.marketId);
    return live ? { yes: live.yes, no: live.no } : null;
  };
  const historyIn = (m: V2MarketRecord, timeOf: (block: number) => number | null, yesPrice: bigint | null = null, disputeDeadline: number | null = null) => buildHistory({
    wallet, yesPrice, held: heldIn(m), events, transfers, timeOf,
    market: { marketId: m.marketId, marketAddress: m.marketAddress, yesToken: m.yesTokenAddress, noToken: m.noTokenAddress },
    stage: settlementStage({
      marketState: m.marketState, oracleState: m.oracleState, outcome: m.outcome, closeTime: m.closeTime, tradingCutoff: m.tradingCutoff ?? 0,
      closedEarlyAt: m.closedEarlyAt, nowSec, disputeDeadline,
    }),
  });
  const current = (m: V2MarketRecord) => chain?.live.get(m.marketId)?.record ?? m;

  // Tokens on chain that the stored trades do not explain: a trade made after the index and not saved. Look for it once.
  const lastBlock = (sync as Row[])[0] ? Number((sync as Row[])[0].last_block) : null;
  const net = netHoldings(wallet, transfers);
  const short = records.filter((m) => {
    const held = heldIn(m);
    return held !== null && (held.yes !== (net.get(m.yesTokenAddress.toLowerCase()) ?? 0n) || held.no !== (net.get(m.noTokenAddress.toLowerCase()) ?? 0n));
  });
  if (chain && short.length > 0 && lastBlock !== null) {
    const found = await newestTransfers(client, short, wallet, lastBlock, chain.block).catch(() => []);
    const fresh = found.filter((t) => !stored.has(t.hash.toLowerCase()) && !unsaved.has(t.hash as Hash));
    transfers.push(...fresh);
    const trades = [...new Set(fresh.map((t) => t.hash as Hash))].slice(0, GAP_TRADES);
    for (const reading of await Promise.all(trades.map(receiptOf))) if (reading?.status === 'ok') add(reading.record);
  }

  const mine = records.map(current).filter((m) => historyIn(m, () => null) !== null);
  const [display, deadlines, allTimes] = await Promise.all([
    toSerializableV2Markets(mine, scope),
    chain ? disputeDeadlines(client, mine) : new Map<string, number>(),
    blockTimes(scope, [...events, ...transfers].map((row) => row.block), times),
  ]);
  const facts = new Map(display.map((market) => [market.marketId, factsOf(market)]));

  const positions: PortfolioPosition[] = [];
  const history: WalletHistoryEntry[] = [];
  for (const m of mine) {
    const pool = chain?.live.get(m.marketId)?.reserves ?? null;
    const reserves = pool && !v2PoolUnfunded(pool.yes, pool.no) ? pool : null;
    const deadline = deadlines.get(m.marketId) ?? null;
    const entry = historyIn(m, (block) => allTimes.get(block) ?? null, reserves && yesPriceMicro(reserves.yes, reserves.no), deadline);
    const about = facts.get(m.marketId);
    if (!entry || !about) continue;
    history.push({ ...entry, facts: about });

    const sideOf = (token: 'YES' | 'NO') => entry.sides.find((side) => side.token === token);
    const tokens = (token: 'YES' | 'NO') => { const held = BigInt(sideOf(token)?.heldRaw ?? '0'); return held >= DUST ? held : 0n; };
    // A merge or an earlier claim is money back for both sides together, so the cost of one side is no longer a fact.
    const perSide = entry.known && !entry.trades.some((trade) => trade.kind === 'merge' || trade.kind === 'claim' || trade.kind === 'refund');
    const position = buildPosition({
      wallet, yes: tokens('YES'), no: tokens('NO'), reserves, disputeDeadline: deadline, valueVoided: true, nowSec, events: perSide ? events : null,
      market: {
        marketId: m.marketId, marketAddress: m.marketAddress, question: about.question, marketState: m.marketState, oracleState: m.oracleState,
        outcome: m.outcome, closeTime: m.closeTime, tradingCutoff: m.tradingCutoff ?? 0, closedEarlyAt: m.closedEarlyAt,
      },
    });
    if (!position) continue;
    const priced = (token: 'YES' | 'NO', side: PortfolioPosition['yes']) => side && { ...side, avgPriceMicro: sideOf(token)?.avgPriceMicro ?? null };
    positions.push({
      ...position, yes: priced('YES', position.yes), no: priced('NO', position.no), facts: about,
      // Only what the chain said just now can be claimed. A payout under a cent is not worth a transaction.
      claim: heldIn(m) && position.claim && BigInt(position.claim.payoutRaw) >= DUST ? position.claim : null,
    });
  }
  history.sort((a, b) => (b.lastBlock ?? Number.MAX_SAFE_INTEGER) - (a.lastBlock ?? Number.MAX_SAFE_INTEGER));
  return { source: chain ? 'arc-chain' : 'index', complete: chain !== null && chain.failed === 0, positions, history, unsaved: [...unsaved] };
}
