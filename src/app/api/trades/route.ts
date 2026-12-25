import { NextResponse } from 'next/server';
import type { Hash } from 'viem';
import { clientIp } from '@/lib/ask-grok';
import { indexTarget } from '@/lib/market-index-targets';
import { marketScope } from '@/lib/market-scope';
import { apiNetwork } from '@/lib/network-selection';
import { rateLimiter } from '@/lib/rate-limit';
import { networkClient } from '@/lib/router-trades';
import { isTradeSaved, readTrade, saveTrade } from '@/lib/trade-records';

export const dynamic = 'force-dynamic';

const noStore = { 'Cache-Control': 'private, no-store' };
const MINUTE = 60_000;
const perVisitor = rateLimiter(30, MINUTE);
/** All visitors of this server together, so our own requests to Arc stay bounded. */
const overall = rateLimiter(240, MINUTE);
const MOST_BODY = 2_000;

const answer = (body: Record<string, unknown>, status: number) =>
  NextResponse.json(body, { status, headers: status === 429 || status === 503 ? { ...noStore, 'Retry-After': '15' } : noStore });

async function hashOf(req: Request): Promise<Hash | null> {
  const text = await req.text().catch(() => '');
  if (text.length > MOST_BODY) return null;
  try {
    const { hash } = JSON.parse(text) as { hash?: unknown };
    return typeof hash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(hash) ? hash.toLowerCase() as Hash : null;
  } catch {
    return null;
  }
}

/**
 * Saves one confirmed trade, sale, merge or claim the moment it happened. The body is `{ hash }` and only the hash is used:
 * the server reads the receipt from Arc itself (trade-records.ts). `retry` tells the browser whether to keep the hash and
 * ask again. On by default; TRADE_RECORDING=off stops all writes, and trades then show from the chain until the next index run.
 */
export async function POST(req: Request) {
  const network = apiNetwork(req.url);
  const target = indexTarget(network);
  if (!target || !marketScope(network).live) return answer({ saved: false, retry: false, error: 'Trading is not open on this network' }, 404);
  if (process.env.TRADE_RECORDING?.trim().toLowerCase() === 'off') return answer({ saved: false, retry: true, error: 'Saving trades is switched off' }, 503);
  if (!perVisitor(clientIp(req)) || !overall('all')) return answer({ saved: false, retry: true, error: 'Too many requests. Try again in a minute.' }, 429);
  const hash = await hashOf(req);
  if (!hash) return answer({ saved: false, retry: false, error: 'A transaction hash is required' }, 400);

  try {
    const sql = target.sql();
    const chainId = BigInt(target.chain.id);
    if (await isTradeSaved(sql, chainId, hash)) return answer({ saved: true }, 200);
    const reading = await readTrade(networkClient(network), target, hash);
    if (reading.status === 'pending') return answer({ saved: false, retry: true, error: 'Arc does not show this transaction yet' }, 202);
    if (reading.status === 'refused') return answer({ saved: false, retry: false, error: reading.reason }, 422);
    await saveTrade(sql, chainId, reading.record);
    return answer({ saved: true }, 200);
  } catch (error) {
    // Only the kind of error: a database error can quote its address.
    console.error('Trade could not be saved:', hash, error instanceof Error ? error.name : 'unknown');
    return answer({ saved: false, retry: true, error: 'The trade could not be saved yet' }, 503);
  }
}
