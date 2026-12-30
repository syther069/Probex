import { NextResponse, type NextRequest } from 'next/server';
import { consoleRequestContext, notFoundResponse } from '@/lib/admin/guard';
import { ADMIN_COOKIE, readSession } from '@/lib/admin/session';
import { askExchange, exchangeUrl, ExchangeUnavailable, finishWork } from '@/lib/exchange/server';

/**
 * Hands the owner's signed request to add or hide a market to the exchange server, reached only as
 * /<ADMIN_CONSOLE_PATH>/exchange/<step> (src/proxy.ts). POST, same origin and a live session, or a 404. It decides nothing: the
 * exchange server checks the signature and asks Arc whether the wallet has the role.
 */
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
  if (!session || !exchangeUrl() || (step !== 'add' && step !== 'hide')) return notFoundResponse();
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
  try {
    const answer = await askExchange(path, JSON.stringify(on));
    if (answer.status < 300) finishWork();
    return json(answer.json, answer.status);
  } catch (error) {
    console.error(`Exchange ${step} market:`, error instanceof ExchangeUnavailable ? error.message : 'unknown');
    return json({ error: 'exchange_unavailable' }, 503);
  }
}

export function GET() {
  return notFoundResponse();
}
