import { NextResponse } from 'next/server';
import { isAddress } from 'viem';
import {
  accountsEnabled,
  checkSignInMessage,
  getSessionSecret,
  readSessionAddressFromRequest,
  sessionClearCookie,
  sessionCookieValue,
  sessionSetCookie,
} from '@/lib/account-session';
import { publicClient } from '@/lib/contracts';
import { clientIp, rateLimiter } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Every check of a signature asks Arc, so one visitor gets a few a minute. */
const checks = rateLimiter(20, 60_000);

const notFound = () => NextResponse.json({ error: 'Not found' }, { status: 404 });
const unavailable = () => NextResponse.json({ error: 'Sign-in is temporarily unavailable' }, { status: 503 });
const unauthorized = (error = 'Sign-in could not be verified') => NextResponse.json({ error }, { status: 401 });

export async function POST(req: Request) {
  if (!accountsEnabled()) return notFound();
  if (!getSessionSecret()) return unavailable();
  const body = await req.json().catch(() => null) as { address?: unknown; message?: unknown; signature?: unknown } | null;
  const { address, message, signature } = body ?? {};
  if (typeof address !== 'string' || !isAddress(address) || typeof message !== 'string'
    || typeof signature !== 'string' || !/^0x[0-9a-fA-F]+$/.test(signature)) {
    return NextResponse.json({ error: 'address, message and signature are required' }, { status: 400 });
  }
  const now = new Date();
  const checked = checkSignInMessage(message, address, now);
  if (!checked.ok) return unauthorized(checked.reason);
  if (!checks(clientIp(req))) return NextResponse.json({ error: 'Too many requests. Try again in a minute.' }, { status: 429, headers: { 'Retry-After': '60' } });
  let verified = false;
  try {
    // publicClient.verifyMessage handles ERC-1271 and ERC-6492 smart-account signatures.
    verified = await publicClient.verifyMessage({ address, message, signature: signature as `0x${string}` });
  } catch {
    verified = false;
  }
  if (!verified) return unauthorized();
  return new Response(null, {
    status: 204,
    headers: { 'Set-Cookie': sessionSetCookie(req, sessionCookieValue(address, now)), 'Cache-Control': 'no-store' },
  });
}

export async function GET(req: Request) {
  if (!accountsEnabled()) return notFound();
  const address = readSessionAddressFromRequest(req);
  if (!address) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  return NextResponse.json({ address }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function DELETE(req: Request) {
  if (!accountsEnabled()) return notFound();
  return new Response(null, { status: 204, headers: { 'Set-Cookie': sessionClearCookie(req) } });
}
