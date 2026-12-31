import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import {
  BaseError,
  createPublicClient,
  decodeEventLog,
  getAddress,
  http,
  type Abi,
  type Address,
  type Chain,
  type Hash,
  type Log,
  type PublicClient,
  type Transport,
} from 'viem';
import { authorizeCronRequest } from '@/lib/cron-auth';
import { chainMismatch } from '@/lib/v2-settlement-readiness';
import { USDC_ABI } from '@/lib/contracts';
import {
  ARCSIGNAL_FACTORY_V2_1_ABI,
  ARCSIGNAL_MARKET_V2_1_ABI,
  ARCSIGNAL_ROUTER_V2_1_ABI,
  CATEGORY_REGISTRY_V2_1_ABI,
  FEE_CONTROLLER_V2_1_ABI,
  ORACLE_POLICY_REGISTRY_V2_1_ABI,
  OUTCOME_TOKEN_V2_1_ABI,
  PREDICTION_MARKET_AMM_V2_1_ABI,
} from '@/lib/contracts-v2_1';
import type { getSql } from '@/lib/db';
import { eventForecastsEnabled } from '@/lib/signal-intelligence/flags';
import {
  serializeV2EventArgs,
  v2ChunkEnd,
  v2MarketStateLabel,
  v2OracleStateLabel,
  v2OutcomeLabel,
} from '@/lib/v2-indexer-helpers';

/**
 * The indexer shared by index-v2_1 (testnet) and index-v3 (mainnet plan PR 13), and run by the owner console. One projection into the same tables;
 * the target names the chain, the contracts, the cursor and the database. The router, AMM, outcome token, fee
 * controller and registries have the same ABI in V2.1 and V3 (scripts/export-v3-abis.mjs checks it), so only the
 * factory, market and oracle ABIs come from the target. Needs migration 013 (trading_cutoff, closed_early_at).
 */
export type IndexerTarget = {
  label: 'V2.1' | 'V3';
  chain: Chain;
  rpcUrl: string;
  factory: Address;
  router: Address | null;
  deploymentBlock: bigint;
  /** The factory event that announces a market. */
  createdEvent: 'MarketCreatedV2_1' | 'MarketCreatedV3';
  abis: { factory: Abi; market: Abi; oracle: Abi };
  /** This indexer's cursor in sync_state, and the cursors of others on the same tables, rewound after a reorg reset. */
  syncId: string;
  otherSyncIds: string[];
  sql: () => ReturnType<typeof getSql>;
};

const CHUNK_SIZE = 2_000n;
/** Arc's public RPC refuses a log query over more contracts than this (20 passed and 25 did not, 2026-12-25), however few blocks it covers. */
const LOG_CONTRACTS = 20;
/**
 * The pause after each log query. Arc's public RPC refuses after about five in a row, so a step with 20 markets could never
 * finish (measured 2026-12-29: 24 of 24 passed with 500 ms between them, 8 of 20 with 250 ms).
 */
const LOG_PAUSE_MS = 700;
const LEASE_SECONDS = 55;

type StoredAddress = {
  market_id: string;
  market_address: string;
  amm_address: string;
  yes_token_address: string;
  no_token_address: string;
  oracle_adapter_address: string;
  created_block: string;
  market_state: string;
};

type PreparedLog = {
  address: Address;
  transactionHash: Hash;
  logIndex: number;
  blockNumber: bigint;
  blockHash: Hash;
  eventName: string;
  payload: string;
  args: Record<string, unknown>;
};

type OutcomeTransfer = {
  marketId: Hash;
  tokenAddress: Address;
  transactionHash: Hash;
  logIndex: number;
  blockNumber: bigint;
  from: Address;
  to: Address;
  amount: bigint;
};

type HydratedMarket = {
  marketId: Hash;
  marketAddress: Address;
  ammAddress: Address;
  yesTokenAddress: Address;
  noTokenAddress: Address;
  collateralAddress: Address;
  oracleAdapterAddress: Address;
  protocolVersion: number;
  metadataSchemaVersion: number;
  categoryId: number;
  categoryVersion: number;
  oraclePolicyId: number;
  oraclePolicyVersion: number;
  feeVersion: number;
  closeTime: bigint;
  liveness: bigint;
  voidAfter: bigint;
  termsHash: Hash;
  resolutionSourceHash: Hash;
  ancillaryDataHash: Hash;
  metadataURI: string;
  marketState: string;
  oracleState: string;
  outcome: string | null;
  oracleRequestKey: Hash;
  resolutionRequestedAt: bigint;
  collateralLiability: bigint;
  collateralBalance: bigint;
  createdBlock: bigint;
  tradingCutoff: bigint;
  closedEarlyAt: bigint;
};

function readCount(value: string | undefined, fallback: number) {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error('Invalid V2 indexer numeric configuration');
  return parsed;
}

function decodeLog(log: Log, abi: Abi) {
  const decoded = decodeEventLog({ abi, data: log.data, topics: log.topics, strict: true });
  if (!log.transactionHash || log.blockNumber === null || !log.blockHash) throw new Error('V2 RPC log lacks block metadata');
  const logIndex = Number(log.logIndex);
  if (!Number.isSafeInteger(logIndex) || logIndex < 0) throw new Error('V2 RPC log lacks a valid log index');
  return {
    address: log.address,
    transactionHash: log.transactionHash,
    logIndex,
    blockNumber: log.blockNumber,
    blockHash: log.blockHash,
    eventName: String(decoded.eventName),
    payload: serializeV2EventArgs(decoded.args),
    args: decoded.args as unknown as Record<string, unknown>,
  };
}

/** Every function read here is the same in V2.1 and V3 (contracts-v3.test.ts), so the V2.1 ABI types both. */
async function hydrateMarket(client: PublicClient, address: Address, blockNumber: bigint, createdBlock: bigint): Promise<HydratedMarket> {
  // Reads made together travel as one request (the client's multicall batching), across all markets of the step.
  const values = await Promise.all([
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'marketId', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'PROTOCOL_VERSION', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'metadataSchemaVersion', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'categoryId', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'categoryVersion', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'oraclePolicyId', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'oraclePolicyVersion', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'feeVersion', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'closeTime', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'liveness', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'voidAfter', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'termsHash', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'resolutionSourceHash', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'ancillaryDataHash', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'metadataURI', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'marketState', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'oracleState', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'outcome', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'oracleRequestKey', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'resolutionRequestedAt', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'collateralLiability', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'yesToken', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'noToken', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'collateral', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'oracleAdapter', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'amm', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'tradingCutoff', blockNumber }),
    client.readContract({ address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'closedEarlyAt', blockNumber }),
  ]);
  const collateralAddress = values[23];
  const collateralBalance = await client.readContract({
    address: collateralAddress,
    abi: USDC_ABI,
    functionName: 'balanceOf',
    args: [address],
    blockNumber,
  });
  return {
    marketId: values[0],
    marketAddress: address,
    protocolVersion: Number(values[1]),
    metadataSchemaVersion: Number(values[2]),
    categoryId: Number(values[3]),
    categoryVersion: Number(values[4]),
    oraclePolicyId: Number(values[5]),
    oraclePolicyVersion: Number(values[6]),
    feeVersion: Number(values[7]),
    closeTime: values[8],
    liveness: values[9],
    voidAfter: values[10],
    termsHash: values[11],
    resolutionSourceHash: values[12],
    ancillaryDataHash: values[13],
    metadataURI: values[14],
    marketState: v2MarketStateLabel(Number(values[15])),
    oracleState: v2OracleStateLabel(Number(values[16])),
    outcome: v2OutcomeLabel(Number(values[17])),
    oracleRequestKey: values[18],
    resolutionRequestedAt: values[19],
    collateralLiability: values[20],
    yesTokenAddress: values[21],
    noTokenAddress: values[22],
    collateralAddress,
    oracleAdapterAddress: values[24],
    ammAddress: values[25],
    collateralBalance,
    createdBlock,
    tradingCutoff: BigInt(values[26]),
    closedEarlyAt: BigInt(values[27]),
  };
}

/** What one indexing step did, as the cron routes report it. */
export type IndexReport = {
  indexed?: boolean; skipped?: boolean; reorgReset?: boolean; complete?: boolean; reason?: string; error?: string; message?: string;
  fromBlock?: string; toBlock?: string; finalizedBlock?: string; events?: number; marketsHydrated?: number;
  /** The RPC refused because of its request limit. Nothing is wrong: the same step works after a pause. */
  throttled?: boolean;
};

function isThrottled(error: unknown): boolean {
  const limited = (e: unknown) => (e as { status?: number })?.status === 429 || (e instanceof Error && /rate limit|too many requests/i.test(e.message));
  return limited(error) || (error instanceof BaseError && error.walk(limited) !== null);
}

/** Repeats a failed request twice, except after a rate refusal: asking again at once only uses up more of the limit. */
function indexTransport(url: string): Transport {
  return (options) => {
    const transport = http(url, { retryCount: 0, timeout: 8_000 })(options);
    const request = (async (args: never) => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await transport.request(args);
        } catch (error) {
          const code = (error as { code?: number }).code;
          if (attempt === 2 || isThrottled(error) || code === -32600 || code === -32601 || code === -32602) throw error;
          await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt));
        }
      }
    }) as typeof transport.request;
    return { ...transport, request };
  };
}

const indexClient = (target: IndexerTarget) => createPublicClient({
  chain: target.chain,
  transport: indexTransport(target.rpcUrl),
  batch: { multicall: true },
}) as PublicClient;

const readConfirmations = () => BigInt(readCount(process.env.V2_INDEX_CONFIRMATIONS, 1));

/** The cron routes: the job password, then one step. `target` is null when this generation is not configured here; `off` says why. */
export async function syncMarkets(request: Request, target: IndexerTarget | null, off: string) {
  const authorization = authorizeCronRequest(request);
  if (!authorization.ok) return authorization.response;
  if (!target) return NextResponse.json({ indexed: false, skipped: true, reason: off });
  const { body, status } = await indexNextBlocks(target, CHUNK_SIZE);
  return NextResponse.json(body, { status });
}

/** Public RPCs allow at most 10,000 blocks in one log query. */
const CATCH_UP_CHUNK_SIZE = 10_000n;

/** How long to leave the RPC alone after a rate refusal. It accepted requests again within about 5 seconds when measured. */
const RATE_PAUSE_MS = 10_000;

/** `throttled`: the last step was refused by the request limit, so the time ran out while waiting. */
export type CatchUpReport = { complete: boolean; blocksLeft: number | null; error: string | null; throttled?: boolean };

/**
 * The owner console's "Update site": steps until the newest block or the end of the time budget. Large steps first, because
 * days can lie between two updates. A public RPC refuses a call now and then: after a failure it pauses and goes on in
 * small steps, and it gives up after three failures in a row. The request limit is not a failure: it waits, for as long as
 * its time allows, and repeats the step in the same size, because smaller steps need more requests.
 */
export async function catchUpIndex(target: IndexerTarget, options: {
  budgetMs: number; now?: () => number; wait?: (ms: number) => Promise<unknown>; step?: (target: IndexerTarget, chunkSize: bigint) => Promise<{ body: IndexReport; status: number }>;
}): Promise<CatchUpReport> {
  const { budgetMs, now = Date.now, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), step = indexNextBlocks } = options;
  const started = now();
  let chunk = CATCH_UP_CHUNK_SIZE;
  let blocksLeft: number | null = null;
  let failures = 0;
  let throttled = false;
  do {
    const { body } = await step(target, chunk);
    throttled = body.throttled === true;
    if (throttled) {
      await wait(RATE_PAUSE_MS);
      continue;
    }
    failures = body.error ? failures + 1 : 0;
    if (body.error) {
      if (failures === 3) return { complete: false, blocksLeft, error: body.error };
      chunk = CHUNK_SIZE;
      await wait(2_000);
    } else if (body.skipped) {
      return { complete: false, blocksLeft, error: 'Another update is already running. Try again in a minute.' };
    } else if (!body.reorgReset) {
      if (!body.indexed || body.complete) return { complete: true, blocksLeft: 0, error: null };
      blocksLeft = Number(body.finalizedBlock) - Number(body.toBlock);
    }
  } while (now() - started < budgetMs);
  return { complete: false, blocksLeft, error: null, ...(throttled ? { throttled } : {}) };
}

/** The markets of this generation that the index has. */
async function readKnownMarkets(sql: ReturnType<typeof getSql>, { label, createdEvent, chain }: IndexerTarget): Promise<StoredAddress[]> {
  return await sql`
    select market_id, market_address, amm_address, yes_token_address, no_token_address,
      oracle_adapter_address, created_block, market_state
    from markets_v2 where chain_id = ${BigInt(chain.id)} and (to_jsonb(markets_v2.*) ->> 'trading_cutoff') is not null
      -- V3 rows also have a cutoff: read only the markets this factory made, so V2.1 and V3 can share a chain.
      and (${label}::text = 'V2.1' or exists (select 1 from indexed_events_v2 e where e.chain_id = markets_v2.chain_id
        and e.event_name = ${createdEvent} and lower(e.payload ->> 'market') = lower(markets_v2.market_address)))
  ` as StoredAddress[];
}

const isUnfinished = (row: StoredAddress) => row.market_state === 'OPEN' || row.market_state === 'CLOSED';

/** Every market read at one block costs about 30 calls in a batch, so one refresh takes at most this many. */
const REFRESH_LIMIT = 50;

/**
 * Brings the stored state of markets up to the chain without reading any event, so the public pages show a result at once
 * and do not wait for the index to get there. With an action: its market, at the block of its transaction. Without one:
 * every unfinished market, at the newest block. It only updates rows the index has, and only from an older block; trades and
 * other events still come from the index steps. Throws when the chain or the database cannot be read.
 */
export async function refreshMarkets(target: IndexerTarget, action?: { market: string; txHash: string }): Promise<{ known: boolean; updated: number }> {
  const client = indexClient(target);
  const mismatch = chainMismatch(await client.getChainId(), target.chain.id);
  if (mismatch) throw new Error(mismatch);
  const sql = target.sql();
  const stored = await readKnownMarkets(sql, target);
  const rows = action ? stored.filter((r) => r.market_address.toLowerCase() === action.market.toLowerCase()) : stored.filter(isUnfinished).slice(0, REFRESH_LIMIT);
  if (rows.length === 0) return { known: !action, updated: 0 };
  const block = action ? (await client.getTransactionReceipt({ hash: action.txHash as Hash })).blockNumber : await client.getBlockNumber() - readConfirmations();
  const markets = await Promise.all(rows.map((r) => hydrateMarket(client, getAddress(r.market_address), block, BigInt(r.created_block))));
  const written = await Promise.all(markets.map((m) => sql`
    update markets_v2 set market_state = ${m.marketState}, oracle_state = ${m.oracleState}, outcome = ${m.outcome}, oracle_request_key = ${m.oracleRequestKey},
      resolution_requested_at = ${m.resolutionRequestedAt}, collateral_liability = ${m.collateralLiability},
      closed_early_at = ${m.closedEarlyAt === 0n ? null : m.closedEarlyAt}, updated_block = ${block}, updated_at = now()
    where chain_id = ${BigInt(target.chain.id)} and market_id = ${m.marketId} and updated_block < ${block} returning market_id`));
  return { known: true, updated: written.filter((r) => r.length > 0).length };
}

/** Projects the next `chunkSize` blocks (V2_INDEX_CHUNK_SIZE wins) into the index, in one transaction under a lease. */
export async function indexNextBlocks(
  target: IndexerTarget, chunkSize: bigint, wait: (ms: number) => Promise<unknown> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<{ body: IndexReport; status: number }> {
  const { label, factory, router, syncId } = target;
  const chainId = BigInt(target.chain.id);
  const client = indexClient(target);
  // Refuse to index if the RPC is a different network than configured. On 2026-11-20 six testnet
  // markets were found stored as mainnet (chain 5042) rows, showing dead markets on the live site.
  const mismatch = chainMismatch(await client.getChainId().catch(() => null), Number(chainId));
  if (mismatch) return { body: { indexed: false, error: mismatch }, status: 503 };

  let sql: ReturnType<typeof getSql>;
  try {
    sql = target.sql();
  } catch {
    // The error is not shown: it can come from code that parses a connection string.
    return { body: { indexed: false, error: `The ${label} index database is not configured` }, status: 503 };
  }
  const leaseToken = randomUUID();
  const confirmations = readConfirmations();
  const startBlock = target.deploymentBlock;
  let leaseAcquired = false;

  try {
    const state = await sql`
      insert into sync_state (id, last_block, lease_token, lease_expires_at)
      values (${syncId}, ${startBlock - 1n}, ${leaseToken}, now() + (${LEASE_SECONDS} * interval '1 second'))
      on conflict (id) do update set lease_token = excluded.lease_token, lease_expires_at = excluded.lease_expires_at
      where sync_state.lease_expires_at is null or sync_state.lease_expires_at <= now()
      returning last_block
    `;
    if (state.length === 0) return { body: { indexed: false, skipped: true, reason: `${label} indexer lease is held` }, status: 200 };
    leaseAcquired = true;
    const savedBlock = BigInt(String(state[0].last_block));
    const lastBlock = savedBlock < startBlock - 1n ? startBlock - 1n : savedBlock;
    if (lastBlock >= startBlock) {
      const checkpoints = await sql`
        select block_hash from v2_index_checkpoints
        where chain_id = ${chainId} and block_number = ${lastBlock} limit 1
      `;
      if (checkpoints.length > 0) {
        const canonicalBlock = await client.getBlock({ blockNumber: lastBlock });
        if (canonicalBlock.hash.toLowerCase() !== String(checkpoints[0].block_hash).toLowerCase()) {
          await sql.transaction([
            sql`delete from market_reconciliation_v2 where chain_id = ${chainId}`,
            sql`delete from outcome_transfers_v2 where chain_id = ${chainId}`,
            sql`delete from markets_v2 where chain_id = ${chainId}`,
            sql`delete from indexed_events_v2 where chain_id = ${chainId}`,
            sql`delete from v2_index_checkpoints where chain_id = ${chainId}`,
            sql`update sync_state set last_block = ${startBlock - 1n}, updated_at = now()
                where id = ${syncId} and lease_token = ${leaseToken}`,
            // The tables are shared with the other indexers: rewind their cursors too so they replay their markets.
            ...target.otherSyncIds.map((otherSyncId) => sql`update sync_state set last_block = 0, updated_at = now() where id = ${otherSyncId}`),
          ], { isolationLevel: 'Serializable' });
          return {
            status: 200,
            body: {
              indexed: false,
              reorgReset: true,
              reason: 'V2 checkpoint hash changed; V2 projections were reset for canonical replay',
            },
          };
        }
      }
    }
    const latest = await client.getBlockNumber();
    const finalized = latest > confirmations ? latest - confirmations : 0n;
    if (lastBlock >= finalized) return { body: { indexed: false, fromBlock: lastBlock.toString(), finalizedBlock: finalized.toString() }, status: 200 };

    const fromBlock = lastBlock + 1n;
    const toBlock = v2ChunkEnd(fromBlock, finalized, BigInt(readCount(process.env.V2_INDEX_CHUNK_SIZE, Number(chunkSize))));
    const knownRows = await readKnownMarkets(sql, target);
    const knownCreatedBlocks = new Map(knownRows.map((row) => [row.market_address.toLowerCase(), BigInt(row.created_block)]));
    const outcomeTokenMarkets = new Map<string, Hash>();
    const prepared: PreparedLog[] = [];
    const outcomeTransfers: OutcomeTransfer[] = [];
    // Checksummed: logs carry lower-case addresses, and the same market in two spellings would be read and written twice.
    const affected = new Set<Address>();

    // Every contract is asked for its logs once, up to LOG_CONTRACTS in one query. A log can announce more contracts (a new
    // market, then its tokens): they join the queue and are read for the same blocks.
    const readers = new Map<string, (log: Log) => void>();
    const waiting: Address[] = [];
    const watch = (address: Address, onLog: (log: Log) => void) => {
      if (readers.has(address.toLowerCase())) return;
      readers.set(address.toLowerCase(), onLog);
      waiting.push(address);
    };
    const readWaiting = async () => {
      while (waiting.length > 0) {
        const logs = await client.getLogs({ address: waiting.splice(0, LOG_CONTRACTS), fromBlock, toBlock });
        for (const log of logs) readers.get(log.address.toLowerCase())?.(log);
        await wait(LOG_PAUSE_MS);
      }
    };
    const store = (abi: Abi) => (log: Log) => { prepared.push(decodeLog(log, abi)); };
    const watchAmm = (address: Address) => watch(address, store(PREDICTION_MARKET_AMM_V2_1_ABI as Abi));
    const watchOracle = (address: Address) => watch(address, store(target.abis.oracle));
    const watchToken = (address: Address, marketId: Hash) => {
      outcomeTokenMarkets.set(address.toLowerCase(), marketId);
      watch(address, (log) => {
        const decoded = decodeLog(log, OUTCOME_TOKEN_V2_1_ABI as Abi);
        prepared.push(decoded);
        if (decoded.eventName !== 'Transfer') return;
        outcomeTransfers.push({
          marketId: outcomeTokenMarkets.get(log.address.toLowerCase()) as Hash,
          tokenAddress: log.address,
          transactionHash: decoded.transactionHash,
          logIndex: decoded.logIndex,
          blockNumber: decoded.blockNumber,
          from: decoded.args.from as Address,
          to: decoded.args.to as Address,
          amount: decoded.args.value as bigint,
        });
      });
    };
    const watchMarket = (address: Address) => watch(address, (log) => {
      const decoded = decodeLog(log, target.abis.market);
      prepared.push(decoded);
      affected.add(getAddress(log.address));
      if (decoded.eventName === 'MarketInitialized') {
        watchToken(decoded.args.yesToken as Address, decoded.args.marketId as Hash);
        watchToken(decoded.args.noToken as Address, decoded.args.marketId as Hash);
      }
    });

    watch(factory, (log) => {
      const decoded = decodeLog(log, target.abis.factory);
      prepared.push(decoded);
      if (decoded.eventName === target.createdEvent) {
        const market = decoded.args.market as Address;
        affected.add(getAddress(market));
        knownCreatedBlocks.set(market.toLowerCase(), decoded.blockNumber);
        watchMarket(market);
        watchAmm(decoded.args.amm as Address);
      }
    });
    // Router Bought and Sold feed the Portfolio cost basis. Skipped when the router is not configured; other router
    // logs are ignored rather than stored.
    if (router) watch(router, (log) => {
      let decoded: ReturnType<typeof decodeLog>;
      try {
        decoded = decodeLog(log, ARCSIGNAL_ROUTER_V2_1_ABI as Abi);
      } catch {
        return;
      }
      if (decoded.eventName === 'Bought' || decoded.eventName === 'Sold') prepared.push(decoded);
    });
    const [categoryRegistry, oraclePolicyRegistry, feeController] = await Promise.all([
      client.readContract({ address: factory, abi: ARCSIGNAL_FACTORY_V2_1_ABI, functionName: 'categoryRegistry', blockNumber: toBlock }),
      client.readContract({ address: factory, abi: ARCSIGNAL_FACTORY_V2_1_ABI, functionName: 'oraclePolicyRegistry', blockNumber: toBlock }),
      client.readContract({ address: factory, abi: ARCSIGNAL_FACTORY_V2_1_ABI, functionName: 'feeController', blockNumber: toBlock }),
    ]);
    watch(categoryRegistry, store(CATEGORY_REGISTRY_V2_1_ABI as Abi));
    watch(oraclePolicyRegistry, store(ORACLE_POLICY_REGISTRY_V2_1_ABI as Abi));
    watch(feeController, store(FEE_CONTROLLER_V2_1_ABI as Abi));
    for (const row of knownRows) {
      watchMarket(row.market_address as Address);
      watchAmm(row.amm_address as Address);
      watchToken(row.yes_token_address as Address, row.market_id as Hash);
      watchToken(row.no_token_address as Address, row.market_id as Hash);
      watchOracle(row.oracle_adapter_address as Address);
    }
    await readWaiting();

    for (const row of knownRows.filter(isUnfinished).slice(0, 25)) {
      affected.add(getAddress(row.market_address));
    }
    const hydrated = await Promise.all([...affected].map((address) => hydrateMarket(
      client,
      address,
      toBlock,
      knownCreatedBlocks.get(address.toLowerCase()) ?? toBlock,
    )));
    for (const market of hydrated) watchOracle(market.oracleAdapterAddress);
    await readWaiting();

    const queries = prepared.map((event) => sql`
      insert into indexed_events_v2 (
        chain_id, contract_address, transaction_hash, log_index, block_number, block_hash, event_name, payload
      ) values (
        ${chainId}, ${event.address}, ${event.transactionHash}, ${event.logIndex}, ${event.blockNumber},
        ${event.blockHash}, ${event.eventName}, ${event.payload}::jsonb
      ) on conflict (chain_id, contract_address, transaction_hash, log_index) do nothing
    `);
    for (const transfer of outcomeTransfers) {
      queries.push(sql`
        insert into outcome_transfers_v2 (
          chain_id, market_id, token_address, transaction_hash, log_index, block_number,
          from_address, to_address, amount
        ) values (
          ${chainId}, ${transfer.marketId}, ${transfer.tokenAddress}, ${transfer.transactionHash},
          ${transfer.logIndex}, ${transfer.blockNumber}, ${transfer.from}, ${transfer.to}, ${transfer.amount}
        ) on conflict (chain_id, token_address, transaction_hash, log_index) do nothing
      `);
    }
    for (const market of hydrated) {
      queries.push(sql`
        insert into markets_v2 (
          chain_id, market_id, market_address, amm_address, yes_token_address, no_token_address,
          collateral_address, oracle_adapter_address, protocol_version, metadata_schema_version, category_id, category_version,
          oracle_policy_id, oracle_policy_version, fee_version, close_time, liveness, void_after, terms_hash,
          resolution_source_hash, ancillary_data_hash, metadata_uri, market_state, oracle_state, outcome,
          oracle_request_key, resolution_requested_at, collateral_liability, created_block, updated_block,
          trading_cutoff, closed_early_at
        ) values (
          ${chainId}, ${market.marketId}, ${market.marketAddress}, ${market.ammAddress}, ${market.yesTokenAddress},
          ${market.noTokenAddress}, ${market.collateralAddress}, ${market.oracleAdapterAddress}, ${market.protocolVersion},
          ${market.metadataSchemaVersion}, ${market.categoryId}, ${market.categoryVersion}, ${market.oraclePolicyId},
          ${market.oraclePolicyVersion}, ${market.feeVersion}, ${market.closeTime}, ${market.liveness}, ${market.voidAfter},
          ${market.termsHash}, ${market.resolutionSourceHash}, ${market.ancillaryDataHash}, ${market.metadataURI},
          ${market.marketState}, ${market.oracleState}, ${market.outcome}, ${market.oracleRequestKey},
          ${market.resolutionRequestedAt},
          ${market.collateralLiability}, ${market.createdBlock}, ${toBlock},
          ${market.tradingCutoff}, ${market.closedEarlyAt === 0n ? null : market.closedEarlyAt}
        ) on conflict (chain_id, market_id) do update set
          closed_early_at = excluded.closed_early_at,
          market_state = excluded.market_state, oracle_state = excluded.oracle_state, outcome = excluded.outcome,
          oracle_request_key = excluded.oracle_request_key,
          resolution_requested_at = excluded.resolution_requested_at,
          collateral_liability = excluded.collateral_liability,
          updated_block = excluded.updated_block, updated_at = now()
        -- refreshMarkets can write a newer state before the index gets there. An older step must not take it back.
        where markets_v2.updated_block <= excluded.updated_block
      `);
      // Event forecasts: queue an AI forecast job for an open market. The job table references the markets_index display
      // row, so enqueue only when that row exists (operations.ts backfills the rest). Mirrored venue markets are skipped.
      if (eventForecastsEnabled() && market.marketState === 'OPEN') {
        queries.push(sql`
          insert into signal_generation_jobs (market_id, status)
          select ${market.marketId}, 'scheduled'
          where exists (
            select 1 from markets_index m
            where m.market_id = ${market.marketId} and m.chain_id = ${chainId} and not m.resolved and m.status = 'OPEN'
              and coalesce(nullif(m.analysis_json->>'source', ''), 'x-intent') = 'x-intent' and nullif(m.analysis_json->>'thesisSide', '') is null
          )
          on conflict (market_id) do nothing
        `);
      }
      const surplus = market.collateralBalance - market.collateralLiability;
      queries.push(sql`
        insert into market_reconciliation_v2 (
          chain_id, market_address, checked_block, collateral_balance, collateral_liability,
          surplus, oracle_state, market_state, is_solvent
        ) values (
          ${chainId}, ${market.marketAddress}, ${toBlock}, ${market.collateralBalance},
          ${market.collateralLiability}, ${surplus}, ${market.oracleState}, ${market.marketState}, ${surplus >= 0n}
        ) on conflict (chain_id, market_address, checked_block) do nothing
      `);
    }
    const checkpointBlock = await client.getBlock({ blockNumber: toBlock });
    queries.push(sql`
      insert into v2_index_checkpoints (chain_id, block_number, block_hash)
      values (${chainId}, ${toBlock}, ${checkpointBlock.hash})
      on conflict (chain_id, block_number) do update set block_hash = excluded.block_hash
    `);
    // Compare-and-set (review I6): the other indexer may rewind this cursor after a reorg reset without holding our
    // lease. If the cursor moved or the lease expired, the guard divides by zero and the whole batch rolls back.
    queries.push(sql`
      with advanced as (
        update sync_state set last_block = ${toBlock}, updated_at = now(),
          lease_expires_at = now() + (${LEASE_SECONDS} * interval '1 second')
        where id = ${syncId} and lease_token = ${leaseToken} and lease_expires_at > now()
          and last_block = ${savedBlock}
        returning last_block
      )
      select 1 / (select count(*)::int from advanced) as advanced
    `);
    await sql.transaction(queries, { isolationLevel: 'Serializable' }).catch((error: unknown) => {
      if (String(error).includes('division by zero')) {
        throw new Error('V2 indexer cursor moved or lease expired before commit; the batch was rolled back');
      }
      throw error;
    });
    return {
      status: 200,
      body: {
        indexed: true,
        fromBlock: fromBlock.toString(),
        toBlock: toBlock.toString(),
        finalizedBlock: finalized.toString(),
        events: prepared.length,
        marketsHydrated: hydrated.length,
        complete: toBlock === finalized,
      },
    };
  } catch (error) {
    console.error(`${label} indexer failed:`, error);
    return { body: { error: `${label} indexer failed`, message: error instanceof Error ? error.message : String(error), ...(isThrottled(error) ? { throttled: true } : {}) }, status: 500 };
  } finally {
    if (leaseAcquired) {
      await sql`
        update sync_state set lease_token = null, lease_expires_at = null
        where id = ${syncId} and lease_token = ${leaseToken}
      `.catch((error) => console.error(`${label} indexer lease release failed:`, error));
    }
  }
}
