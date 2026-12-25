/**
 * Buys and sells on a V3 network's router, read straight from Arc (mainnet plan PR 14). The daily limit and the cost of a
 * position need the newest trades, and nothing updates our index on a schedule.
 *
 * One log query takes at most 10,000 blocks, so the chain is read in fixed pieces of that size. A piece that is some way
 * behind the newest block never changes, so it is kept for every visitor; only the newest one or two are read each time.
 * A read that fails throws and is not kept, so a missing piece can never pass for "no trades".
 */
import { unstable_cache } from 'next/cache';
import { createPublicClient, http, parseAbi, type Address, type PublicClient } from 'viem';
import { getNetwork, type NetworkId } from './networks';
import { serverRpcUrl } from './networks-server';

const TRADES = parseAbi([
  'event Bought(address indexed market, address indexed payer, address indexed recipient, bool yes, uint256 usdcIn, uint256 pairs, uint256 tokensOut)',
  'event Sold(address indexed market, address indexed seller, address indexed recipient, bool yes, uint256 tokensIn, uint256 usdcOut)',
]);

export const PIECE_BLOCKS = 10_000n;
/** A node that lags may answer for blocks it has not fully seen, so a piece is kept only this far behind the newest block. */
const SETTLED_BLOCKS = 500n;
const KEEP_SECONDS = 25 * 3600;
const DAY_SECONDS = 86_400;

/** The same shape as the indexed events (indexed_events_v2), so both can be counted together. */
export type RouterTrade = { eventName: 'Bought' | 'Sold'; block: number; payload: Record<string, string | boolean> };
type Piece = { from: number; startedAt: number; trades: RouterTrade[] };

/** A server client for one network. Public RPCs refuse bursts, so it waits and tries again. `batch`: reads made together travel as one request. */
export const networkClient = (network: NetworkId, { batch = false }: { batch?: boolean } = {}): PublicClient => createPublicClient({
  chain: getNetwork(network).chain, transport: http(serverRpcUrl(network), { retryCount: 5, retryDelay: 300, timeout: 10_000, batch: batch && { wait: 20 } }),
}) as PublicClient;

async function readPiece(client: PublicClient, router: Address, from: bigint, to: bigint): Promise<Piece> {
  const [block, logs] = await Promise.all([
    client.getBlock({ blockNumber: from }), client.getLogs({ address: router, events: TRADES, fromBlock: from, toBlock: to, strict: true }),
  ]);
  return {
    from: Number(from), startedAt: Number(block.timestamp),
    trades: logs.map((log) => ({
      eventName: log.eventName, block: Number(log.blockNumber),
      payload: Object.fromEntries(Object.entries(log.args).map(([name, value]) => [name, typeof value === 'bigint' ? value.toString() : value])),
    })),
  };
}

/** Kept by its arguments, which name the chain, the router and the piece. */
const keptPiece = unstable_cache(
  (network: NetworkId, _chainId: number, router: Address, from: string) => readPiece(networkClient(network), router, BigInt(from), BigInt(from) + PIECE_BLOCKS - 1n),
  ['router-trades-v3'], { revalidate: KEEP_SECONDS },
);

type Back = { pieces: Piece[]; now: number; head: number };

/**
 * Pieces from the newest block back to the first one that `reached` accepts, newest first. Null when that takes more than
 * `most` pieces. Two at a time, because public RPCs refuse more.
 */
async function piecesBack(network: NetworkId, client: PublicClient, reached: (piece: Piece, now: number) => boolean, most: number): Promise<Back | null> {
  const { chainId, markets: { router, deploymentBlock } } = getNetwork(network);
  if (!router || deploymentBlock === null) throw new Error('The market contracts are not configured');
  const newest = await client.getBlock();
  const [head, now] = [newest.number!, Number(newest.timestamp)];
  const read = (index: bigint) => {
    const from = index * PIECE_BLOCKS;
    const to = from + PIECE_BLOCKS - 1n;
    return to + SETTLED_BLOCKS <= head ? keptPiece(network, chainId, router, from.toString()) : readPiece(client, router, from, to < head ? to : head);
  };
  const pieces: Piece[] = [];
  // There are no trades before the contracts, so the search never goes further back than their piece.
  const first = deploymentBlock / PIECE_BLOCKS;
  for (let index = head / PIECE_BLOCKS; index >= first; index -= 2n) {
    if (pieces.length >= most) return null;
    pieces.push(...await Promise.all(index > first ? [read(index), read(index - 1n)] : [read(index)]));
    if (pieces.some((piece) => reached(piece, now))) break;
  }
  return { pieces, now, head: Number(head) };
}

/**
 * USDC this wallet spent on buys in the last 24 hours, whoever got the tokens. The time of a trade is worked out from the
 * start of its piece and of the next one, because the time between blocks is not fixed.
 */
export async function spentInLastDay(network: NetworkId, wallet: string, client = networkClient(network)): Promise<bigint> {
  // 200 pieces hold a day even with a block every 0.05 seconds.
  const back = await piecesBack(network, client, (piece, now) => piece.startedAt <= now - DAY_SECONDS, 200);
  if (!back) throw new Error('The last 24 hours could not be read');
  const since = back.now - DAY_SECONDS;
  let end = { block: back.head, time: back.now };
  let spent = 0n;
  for (const piece of back.pieces) {
    const perBlock = (end.time - piece.startedAt) / Math.max(1, end.block - piece.from);
    for (const { eventName, block, payload } of piece.trades) {
      if (eventName !== 'Bought' || String(payload.payer).toLowerCase() !== wallet.toLowerCase()) continue;
      if (piece.startedAt + (block - piece.from) * perBlock >= since) spent += BigInt(String(payload.usdcIn));
    }
    end = { block: piece.from, time: piece.startedAt };
  }
  return spent;
}

/** Every trade after `block`, or null when that is too long ago to read (about two days at half a second per block). */
export async function tradesAfter(network: NetworkId, block: number, client = networkClient(network)): Promise<RouterTrade[] | null> {
  const back = await piecesBack(network, client, (piece) => piece.from <= block + 1, 40);
  return back && back.pieces.flatMap((piece) => piece.trades).filter((trade) => trade.block > block);
}
