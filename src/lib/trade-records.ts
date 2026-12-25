/**
 * One confirmed trade, sale, merge or claim, read from its receipt on Arc and saved right away (testnet demo plan).
 *
 * The index moves only when the owner presses "Update site", so a trade is stored here first: the same rows with the same
 * keys as the indexer (market-indexer.ts), so its later run finds them and adds nothing twice. Only the transaction hash
 * comes from outside. Everything else is read from the chain, and a market counts only when the Probex factory knows it.
 * Works for a wallet's own transaction and for a Probex account, whose transactions go through the ERC-4337 entry point:
 * the logs decide, never the address the transaction was sent to.
 */
import { decodeEventLog, toEventSelector, type Abi, type AbiEvent, type Address, type Hash, type Log, type PublicClient } from 'viem';
import {
  ARCSIGNAL_FACTORY_V2_1_ABI, ARCSIGNAL_MARKET_V2_1_ABI, ARCSIGNAL_ROUTER_V2_1_ABI, FEE_CONTROLLER_V2_1_ABI,
  OUTCOME_TOKEN_V2_1_ABI, PREDICTION_MARKET_AMM_V2_1_ABI,
} from './contracts-v2_1';
import type { getSql } from './db';
import type { IndexerTarget } from './market-indexer';
import { serializeV2EventArgs } from './v2-indexer-helpers';

/** A row of indexed_events_v2. `payload` is the JSON text the indexer writes. */
export type EventRow = {
  contractAddress: string; transactionHash: Hash; logIndex: number; blockNumber: bigint; blockHash: Hash; eventName: string; payload: string;
};
/** A row of outcome_transfers_v2. */
export type TransferRow = {
  marketId: Hash; tokenAddress: string; transactionHash: Hash; logIndex: number; blockNumber: bigint; from: string; to: string; amount: bigint;
};
/** `at`: the block's time in Unix seconds, when the node says it. */
export type TradeRecord = { hash: Hash; blockNumber: bigint; at: number | null; events: EventRow[]; transfers: TransferRow[] };
export type TradeReading =
  | { status: 'ok'; record: TradeRecord }
  /** The node has no receipt (yet). */
  | { status: 'pending' }
  | { status: 'refused'; reason: string };

/** What makes a transaction worth saving: a router trade, or one of these from a registered market. */
const MARKET_EVENTS = ['PositionsMinted', 'PairsRedeemed', 'WinningsRedeemed', 'VoidRedemption'];
const selectors = (abi: Abi, names: string[]) =>
  new Set(abi.filter((item): item is AbiEvent => item.type === 'event' && names.includes(item.name)).map((event) => toEventSelector(event)));
const MARKET_TOPICS = selectors(ARCSIGNAL_MARKET_V2_1_ABI as Abi, MARKET_EVENTS);
const ROUTER_TOPICS = selectors(ARCSIGNAL_ROUTER_V2_1_ABI as Abi, ['Bought', 'Sold']);
/** Nobody trades in more markets than this in one transaction; it bounds what a made-up transaction can make us read. */
const MOST_MARKETS = 10;

const lower = (address: string) => address.toLowerCase();

function decode(log: Log, abi: Abi) {
  try {
    const { eventName, args } = decodeEventLog({ abi, data: log.data, topics: log.topics, strict: true });
    return { eventName: String(eventName), args: args as unknown as Record<string, unknown> };
  } catch {
    return null;
  }
}

export async function readTrade(
  client: PublicClient, target: Pick<IndexerTarget, 'chain' | 'factory' | 'router' | 'abis'>, hash: Hash,
  /** `tries`: how often to ask for a receipt the node does not have yet. The waits between are 0.4, 0.8 and 1.6 seconds. */
  options: { wait?: (ms: number) => Promise<unknown>; tries?: number } = {},
): Promise<TradeReading> {
  const { wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), tries = 4 } = options;
  // The testnet factory has the same address as an old mainnet contract, so the wrong chain must never be read.
  if (await client.getChainId() !== target.chain.id) throw new Error('The RPC is on another chain');

  let receipt: Awaited<ReturnType<PublicClient['getTransactionReceipt']>> | null = null;
  for (let attempt = 0; receipt === null; attempt++) {
    try {
      receipt = await client.getTransactionReceipt({ hash });
    } catch (error) {
      if ((error as { name?: string }).name !== 'TransactionReceiptNotFoundError') throw error;
      if (attempt === tries - 1) return { status: 'pending' };
      await wait(400 * 2 ** attempt);
    }
  }
  if (receipt.status !== 'success') return { status: 'refused', reason: 'This transaction failed on Arc, so nothing was traded.' };

  const router = target.router ? lower(target.router) : null;
  const candidates = new Map<string, Address>();
  for (const log of receipt.logs) {
    const topic = log.topics[0];
    if (!topic) continue;
    if (lower(log.address) === router && ROUTER_TOPICS.has(topic)) {
      const market = decode(log, ARCSIGNAL_ROUTER_V2_1_ABI as Abi)?.args.market as Address | undefined;
      if (market) candidates.set(lower(market), market);
    } else if (MARKET_TOPICS.has(topic)) {
      candidates.set(lower(log.address), log.address);
    }
  }
  const markets = [...candidates.values()].slice(0, MOST_MARKETS);
  const refused: TradeReading = { status: 'refused', reason: 'This transaction is not a Probex trade.' };
  if (markets.length === 0) return refused;

  const reads = await client.multicall({
    allowFailure: true,
    batchSize: 0,
    contracts: [
      { address: target.factory, abi: ARCSIGNAL_FACTORY_V2_1_ABI, functionName: 'feeController' as const },
      ...markets.flatMap((address) => [
        { address: target.factory, abi: ARCSIGNAL_FACTORY_V2_1_ABI, functionName: 'isRegisteredMarket' as const, args: [address] as const },
        ...(['marketId', 'amm', 'yesToken', 'noToken'] as const).map((functionName) => ({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName })),
      ]),
    ],
  } as unknown as Parameters<PublicClient['multicall']>[0]) as { status: string; result?: unknown }[];

  const abiOf = new Map<string, Abi>();
  const tokenMarket = new Map<string, Hash>();
  markets.forEach((address, index) => {
    const [registered, ...facts] = reads.slice(1 + index * 5, 6 + index * 5);
    if (registered?.status !== 'success') throw new Error('The Probex factory could not be read');
    if (registered.result !== true) return;
    if (facts.length !== 4 || facts.some((fact) => fact.status !== 'success')) throw new Error('A Probex market could not be read');
    const [marketId, amm, yesToken, noToken] = facts.map((fact) => fact.result) as [Hash, Address, Address, Address];
    abiOf.set(lower(address), target.abis.market);
    abiOf.set(lower(amm), PREDICTION_MARKET_AMM_V2_1_ABI as Abi);
    for (const token of [yesToken, noToken]) {
      abiOf.set(lower(token), OUTCOME_TOKEN_V2_1_ABI as Abi);
      tokenMarket.set(lower(token), marketId);
    }
  });
  if (abiOf.size === 0) return refused;
  if (reads[0].status === 'success') abiOf.set(lower(reads[0].result as Address), FEE_CONTROLLER_V2_1_ABI as Abi);
  if (router) abiOf.set(router, ARCSIGNAL_ROUTER_V2_1_ABI as Abi);

  const events: EventRow[] = [];
  const transfers: TransferRow[] = [];
  for (const log of receipt.logs) {
    const address = lower(log.address);
    const abi = abiOf.get(address);
    const decoded = abi && decode(log, abi);
    if (!decoded) continue;
    // The indexer stores the router's trades and nothing else of it.
    if (address === router && decoded.eventName !== 'Bought' && decoded.eventName !== 'Sold') continue;
    // `log.address` as the node spells it: it is part of the key, and the indexer stores it the same way.
    const where = { transactionHash: log.transactionHash, logIndex: Number(log.logIndex), blockNumber: log.blockNumber };
    events.push({ contractAddress: log.address, ...where, blockHash: log.blockHash, eventName: decoded.eventName, payload: serializeV2EventArgs(decoded.args) });
    const marketId = tokenMarket.get(address);
    if (marketId && decoded.eventName === 'Transfer') {
      transfers.push({ marketId, tokenAddress: log.address, ...where, from: String(decoded.args.from), to: String(decoded.args.to), amount: decoded.args.value as bigint });
    }
  }
  const time = (receipt.logs[0] as { blockTimestamp?: bigint } | undefined)?.blockTimestamp;
  return { status: 'ok', record: { hash, blockNumber: receipt.blockNumber, at: time === undefined ? null : Number(time), events, transfers } };
}

type Sql = ReturnType<typeof getSql>;

/** Whether this transaction is stored already, by this route or by the indexer. Both store all of it in one transaction. */
export async function isTradeSaved(sql: Sql, chainId: bigint, hash: Hash): Promise<boolean> {
  const rows = await sql`select 1 from indexed_events_v2 where chain_id = ${chainId} and transaction_hash = ${hash.toLowerCase()} limit 1`;
  return rows.length > 0;
}

/** Same columns and conflict keys as market-indexer.ts. A row that is there already stays as it is. */
export async function saveTrade(sql: Sql, chainId: bigint, record: TradeRecord): Promise<void> {
  await sql.transaction([
    ...record.events.map((event) => sql`
      insert into indexed_events_v2 (
        chain_id, contract_address, transaction_hash, log_index, block_number, block_hash, event_name, payload
      ) values (
        ${chainId}, ${event.contractAddress}, ${event.transactionHash}, ${event.logIndex}, ${event.blockNumber},
        ${event.blockHash}, ${event.eventName}, ${event.payload}::jsonb
      ) on conflict (chain_id, contract_address, transaction_hash, log_index) do nothing
    `),
    ...record.transfers.map((transfer) => sql`
      insert into outcome_transfers_v2 (
        chain_id, market_id, token_address, transaction_hash, log_index, block_number, from_address, to_address, amount
      ) values (
        ${chainId}, ${transfer.marketId}, ${transfer.tokenAddress}, ${transfer.transactionHash}, ${transfer.logIndex},
        ${transfer.blockNumber}, ${transfer.from}, ${transfer.to}, ${transfer.amount}
      ) on conflict (chain_id, token_address, transaction_hash, log_index) do nothing
    `),
  ]);
}
