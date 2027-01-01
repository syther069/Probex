import { NextResponse } from 'next/server';
import { clientIp } from '@/lib/ask-grok';
import { askExchange, ExchangeUnavailable } from '@/lib/exchange/server';
import { rateLimiter } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

const few = rateLimiter(5, 10 * 60_000);
const MOST_BODY = 24_000;
const answer = (body: object, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
const text = (v: unknown) => (typeof v === 'string' ? v : '');
/** The codes the exchange server gives for a message that needs a change (mainnet/server/src/support.rs). */
const CHANGE = new Set(['message_too_short', 'message_too_long', 'bad_wallet', 'bad_kind']);

/** Takes a message of the Support page and hands it to the exchange server, which checks and keeps it. Nobody can read one here. */
export async function POST(req: Request) {
  const origin = req.headers.get('origin');
  if (!origin || !URL.canParse(origin) || new URL(origin).host !== req.headers.get('host')) return answer({ error: 'bad_request' }, 400);
  const raw = await req.text().catch(() => '');
  if (raw.length > MOST_BODY) return answer({ error: 'message_too_long' }, 413);
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw) as Record<string, unknown>; } catch { return answer({ error: 'bad_request' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return answer({ error: 'bad_request' }, 400);
  // A field that people do not see. A program that fills in everything is told that it worked.
  if (text(body.website)) return answer({ kept: true }, 201);
  if (!few(clientIp(req))) return answer({ error: 'too_many_requests' }, 429);
  const message = { kind: text(body.kind), network: text(body.network), message: text(body.message), contact: text(body.contact), wallet: text(body.wallet), link: text(body.link) };
  try {
    const { status, json } = await askExchange('support', JSON.stringify(message));
    if (status === 201) return answer({ kept: true }, 201);
    const code = text((json as { error?: unknown } | null)?.error);
    if (status === 429 || CHANGE.has(code)) return answer({ error: status === 429 ? 'too_many_requests' : code }, status);
    throw new ExchangeUnavailable(String(status));
  } catch (error) {
    // Never the message itself.
    console.error('Support message not kept:', error instanceof ExchangeUnavailable ? error.message : 'unknown');
    return answer({ error: 'unavailable' }, 503);
  }
}
