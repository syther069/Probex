import { NextResponse } from 'next/server';
import { isAddress, verifyMessage, type Address, type Hex } from 'viem';
import { clientIp } from '@/lib/ask-grok';
import { askMessage, askProblem } from '@/lib/listing-ask';
import { listingsOn, readListing, saveRequest } from '@/lib/listing-store';
import { canOpen } from '@/lib/market-listings';
import { marketScope } from '@/lib/market-scope';
import { apiNetwork } from '@/lib/network-selection';
import { rateLimiter } from '@/lib/rate-limit';
import { networkClient } from '@/lib/router-trades';

export const dynamic = 'force-dynamic';

const MINUTE = 60_000;
const perVisitor = rateLimiter(10, MINUTE);
/** All visitors of this server together: a contract wallet's signature costs a request to Arc. */
const overall = rateLimiter(240, MINUTE);
const MOST_BODY = 10_000;
const headers = { 'Cache-Control': 'private, no-store' };
const refuse = (error: string, status: number) => NextResponse.json({ error }, { status, headers });
const BUSY = 'Too many requests. Try again later.';

type Ask = { marketId: string; address: Address; at: string; signature: Hex };

async function bodyOf(req: Request): Promise<Ask | null> {
  const text = await req.text().catch(() => '');
  if (text.length > MOST_BODY) return null;
  try {
    const { marketId, address, at, signature } = JSON.parse(text) as Record<string, unknown>;
    return typeof marketId === 'string' && /^0x[0-9a-f]{64}$/.test(marketId) && typeof address === 'string' && isAddress(address) && typeof at === 'string'
      && typeof signature === 'string' && /^0x(?:[0-9a-fA-F]{2})+$/.test(signature) ? { marketId, address, at, signature: signature as Hex } : null;
  } catch {
    return null;
  }
}

/** An ordinary wallet is checked here. Only a contract wallet needs Arc (ERC-1271 and ERC-6492). */
async function signedBy({ address, signature }: Ask, message: string): Promise<boolean> {
  if (await verifyMessage({ address, message, signature }).catch(() => false)) return true;
  return networkClient('mainnet').verifyMessage({ address, message, signature }).catch(() => false);
}

/**
 * "Ask to open": stores that this wallet would trade a listing. The wallet signs the exact terms, and the server builds the
 * same text from its own copy. One request per wallet and listing. The answer never says how many wallets asked.
 */
export async function POST(req: Request) {
  const scope = marketScope(apiNetwork(req.url));
  if (scope.version !== 'v3' || !scope.live || !listingsOn()) return refuse('Not found', 404);
  if (!perVisitor(clientIp(req)) || !overall('all')) return refuse(BUSY, 429);
  const ask = await bodyOf(req);
  if (!ask) return refuse('marketId, address, at and signature are required', 400);
  const now = new Date();
  const stale = askProblem(ask.at, now);
  if (stale) return refuse(stale, 400);
  try {
    const listing = await readListing(ask.marketId);
    if (!listing || !canOpen(listing, now.getTime() / 1000)) return refuse('This market can no longer be asked for', 404);
    if (!await signedBy(ask, askMessage(listing, ask.address, ask.at))) return refuse('The signature could not be verified', 401);
    if (await saveRequest(listing.marketId, ask.address) === 'full') return refuse(BUSY, 429);
    return NextResponse.json({ asked: true }, { headers });
  } catch (error) {
    // Only the kind of error: a database error can quote its address.
    console.error('Listing request could not be saved:', error instanceof Error ? error.name : 'unknown');
    return refuse('Your request could not be saved. Try again in a minute.', 503);
  }
}
