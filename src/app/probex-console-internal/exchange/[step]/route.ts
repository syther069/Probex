import { NextResponse, type NextRequest } from 'next/server';
import { consoleRequestContext, notFoundResponse } from '@/lib/admin/guard';
import { ADMIN_COOKIE, readSession } from '@/lib/admin/session';
import { askExchange, exchangeUrl, ExchangeUnavailable, finishWork } from '@/lib/exchange/server';
import { testnetMarket } from '@/lib/exchange/testnet-market';

/**
 * Hands the owner's requests to the exchange server, reached only as /<ADMIN_CONSOLE_PATH>/exchange/<step> (src/proxy.ts). POST,
 * same origin and a live session, or a 404. It decides nothing: the exchange server does, and asks Arc about the wallet's role.
 *   add, hide   a market on or off the list, signed by the wallet
 *   fund        which orders would give a market something to trade against; the wallet signs them one by one later
 *   copy        the link of a testnet market, as the form of a market here. Only this reads the testnet database
 *   mark        a message of the Support page as done, or as open again
 */
const STEPS = ['add', 'hide', 'fund', 'copy', 'mark'];
export const dynamic = 'force-dynamic';
/** As in /api/exchange: the answer, and then the exchange server may finish. */
export const maxDuration = 130;

/** The same as the exchange server takes: the longest words of a market and the signature of a smart wallet. */
const MOST_BODY = 70_000;
const HASH = /^0x[0-9a-f]{64}$/;
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } });

export async function POST(request: NextRequest, { params }: { params: Promise<{ step: string }> }) {
  const ctx = consoleRequestContext(request);
  if (!ctx) return notFoundResponse();
  const session = await readSession(ctx.store, request.cookies.get(ADMIN_COOKIE)?.value, ctx.now);
  const { step } = await params;
  if (!session || !exchangeUrl() || !STEPS.includes(step)) return notFoundResponse();
  const text = await request.text().catch(() => '');
  if (text.length > MOST_BODY) return json({ error: 'too_long' }, 413);
  let body: unknown;
  try { body = JSON.parse(text); } catch { body = null; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'bad_request' }, 400);
  let path = 'markets'; let on: object = body;
  if (step === 'hide') {
    const { id, ...rest } = body as { id?: unknown };
    if (typeof id !== 'string' || !HASH.test(id)) return notFoundResponse();
    path = `markets/${id}/hide`; on = rest;
  }
  if (step === 'fund') path = 'desk/fund';
  if (step === 'mark') {
    const { id, done } = body as { id?: unknown; done?: unknown };
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || typeof done !== 'boolean') return json({ error: 'bad_request' }, 400);
    path = `support/${id}`; on = { done };
  }
  if (step === 'copy') {
    const found = await testnetMarket((body as { link?: unknown }).link);
    if ('error' in found) return json({ error: found.error }, found.error === 'testnet_unavailable' ? 503 : 422);
    path = 'desk/copy'; on = found.market;
  }
  try {
    const answer = await askExchange(path, JSON.stringify(on));
    if (answer.status < 300 && (step === 'add' || step === 'hide')) finishWork();
    return json(answer.json, answer.status);
  } catch (error) {
    console.error(`Exchange ${step}:`, error instanceof ExchangeUnavailable ? error.message : 'unknown');
    return json({ error: 'exchange_unavailable' }, 503);
  }
}

export function GET() {
  return notFoundResponse();
}
