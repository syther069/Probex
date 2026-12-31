import { NextResponse } from 'next/server';
import { clientIp } from '@/lib/ask-grok';
import { askExchange, ExchangeUnavailable, finishPayouts, finishWork } from '@/lib/exchange/server';
import { getNetwork, pagesOpen } from '@/lib/networks';
import { networkEnv } from '@/lib/networks-server';
import { rateLimiter } from '@/lib/rate-limit';
import { tradeBlocked } from '@/lib/trade-country';

export const dynamic = 'force-dynamic';
/** The answer (12 s) and up to two calls after it that let the exchange server finish (WORK_SECONDS each). */
export const maxDuration = 130;

const MINUTE = 60_000;
const reads = rateLimiter(300, MINUTE);
const writes = rateLimiter(30, MINUTE);
/** A signature of 8,192 bytes and an order. */
const MOST_BODY = 24_000;
const headers = { 'Cache-Control': 'private, no-store' };
const refuse = (error: string, status: number) => NextResponse.json({ error }, { status, headers });

const HASH = '0x[0-9a-f]{64}';
const WALLET = '0x[0-9a-fA-F]{40}';
/** The only questions this site passes on. */
const GETS = new RegExp(`^(?:rules|markets/${HASH}|markets/${HASH}/traders|orders/${HASH}|wallets/${WALLET}/orders|wallets/${WALLET}/portfolio|wallets/${WALLET}/markets/${HASH})$`);
const POSTS = new RegExp(`^(?:orders|orders/${HASH}/cancel)$`);

type Context = { params: Promise<{ path: string[] }> };

/** A closed mainnet has no exchange, so its paths do not exist. An open one without a server is only not answering. */
const closed = () => !pagesOpen(getNetwork('mainnet'));

type Seen = Parameters<typeof finishPayouts>[0][number];
/** The markets in an answer: one market, or the ones of a portfolio. The browser checks the answer itself. */
function marketsIn(json: unknown): Seen[] {
  const answer = json as Partial<Seen> & { markets?: { market?: Seen }[] } | null;
  const all = Array.isArray(answer?.markets) ? answer.markets.map((holding) => holding?.market) : [answer];
  return all.filter((m): m is Seen => typeof m?.id === 'string' && typeof m.status === 'string' && typeof m.locked === 'string');
}

async function pass(path: string, body?: string) {
  try {
    const { status, json } = await askExchange(path, body);
    // An accepted order or a cancel leaves work: a match, or a payout that waits.
    if (body !== undefined && status < 300) finishWork();
    if (body === undefined && status === 200) finishPayouts(marketsIn(json));
    return NextResponse.json(json, { status, headers });
  } catch (error) {
    console.error('Exchange unavailable:', error instanceof ExchangeUnavailable ? error.message : 'unknown');
    return refuse('exchange_unavailable', 503);
  }
}

/** Reads of the exchange for the mainnet pages: rules, one market and who traded in it, one wallet, its portfolio, one order. */
export async function GET(req: Request, { params }: Context) {
  const path = (await params).path.join('/');
  if (closed() || !GETS.test(path)) return refuse('not_found', 404);
  if (!reads(clientIp(req))) return refuse('too_many_requests', 429);
  return pass(path);
}

/** Places a signed order or cancels one. The signature is checked by the Rust server; nothing is signed or stored here. */
export async function POST(req: Request, { params }: Context) {
  const path = (await params).path.join('/');
  if (closed() || !POSTS.test(path)) return refuse('not_found', 404);
  if (!writes(clientIp(req))) return refuse('too_many_requests', 429);
  const body = await req.text().catch(() => '');
  if (body.length > MOST_BODY) return refuse('too_long', 413);
  if (path === 'orders') {
    let buy: unknown;
    try { buy = (JSON.parse(body) as { order?: { buy?: unknown } } | null)?.order?.buy; } catch { return refuse('bad_request', 400); }
    // The same rule as for every other trade on mainnet. Selling and cancelling are never blocked.
    try {
      if (buy !== false && tradeBlocked(req.headers.get('x-vercel-ip-country'), networkEnv('TRADE_BLOCKED_COUNTRIES', 'mainnet'))) return refuse('country_blocked', 403);
    } catch {
      // A country setting that cannot be read stops new buys instead of blocking nobody.
      return refuse('exchange_unavailable', 503);
    }
  }
  return pass(path, body);
}
