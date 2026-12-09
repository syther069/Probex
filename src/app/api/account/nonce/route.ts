import { NextResponse } from 'next/server';
import { isAddress } from 'viem';
import { accountsEnabled, buildSignInMessage, getSessionSecret } from '@/lib/account-session';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  if (!accountsEnabled()) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (!getSessionSecret()) return NextResponse.json({ error: 'Sign-in is temporarily unavailable' }, { status: 503 });
  const body = await req.json().catch(() => null) as { address?: unknown } | null;
  const address = body?.address;
  if (typeof address !== 'string' || !isAddress(address)) {
    return NextResponse.json({ error: 'A valid address is required' }, { status: 400 });
  }
  return NextResponse.json({ message: buildSignInMessage(address, new Date()) }, { headers: { 'Cache-Control': 'no-store' } });
}
