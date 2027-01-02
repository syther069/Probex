import { NextResponse } from 'next/server';
import { isAddress } from 'viem';
import {
  buildSignInMessage, checkSignInMessage, getSessionSecret, readSessionAddressFromRequest, sessionCookieValue, sessionSetCookie,
} from '@/lib/account-session';
import { publicClient } from '@/lib/contracts';
import { clientIp, rateLimiter } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Every check of a signature asks Arc, so one visitor gets a few a minute. */
const checks = rateLimiter(20, 60_000);

/**
 * Sign-in for a connected wallet: one free signature, then the same signed cookie Probex accounts use, for 30 days. It works
 * while Probex accounts are off. Without ACCOUNT_SESSION_SECRET it answers 503 and the browser never opens the wallet.
 */
const headers = { 'Cache-Control': 'private, no-store' };
const refuse = (error: string, status: number) => NextResponse.json({ error }, { status, headers });
const off = () => refuse('Sign-in is temporarily unavailable', 503);

/** Whether this wallet is signed in on this device and, when it is not, the message to sign. */
export async function GET(req: Request) {
  if (!getSessionSecret()) return off();
  const address = new URL(req.url).searchParams.get('address') ?? '';
  if (!isAddress(address)) return refuse('A valid address is required', 400);
  if (readSessionAddressFromRequest(req)?.toLowerCase() === address.toLowerCase()) return NextResponse.json({ signedIn: true }, { headers });
  return NextResponse.json({ signedIn: false, message: buildSignInMessage(address, new Date(), { wallet: true }) }, { headers });
}

export async function POST(req: Request) {
  if (!getSessionSecret()) return off();
  const body = await req.json().catch(() => null) as { address?: unknown; message?: unknown; signature?: unknown } | null;
  const { address, message, signature } = body ?? {};
  if (typeof address !== 'string' || !isAddress(address) || typeof message !== 'string'
    || typeof signature !== 'string' || !/^0x[0-9a-fA-F]+$/.test(signature)) {
    return refuse('address, message and signature are required', 400);
  }
  const now = new Date();
  const checked = checkSignInMessage(message, address, now);
  if (!checked.ok) return refuse(checked.reason, 401);
  if (!checks(clientIp(req))) return refuse('Too many requests. Try again in a minute.', 429);
  // Also accepts smart contract wallets (ERC-1271 and ERC-6492).
  const verified = await publicClient.verifyMessage({ address, message, signature: signature as `0x${string}` }).catch(() => false);
  if (!verified) return refuse('Sign-in could not be verified', 401);
  return new Response(null, { status: 204, headers: { ...headers, 'Set-Cookie': sessionSetCookie(req, sessionCookieValue(address, now)) } });
}
