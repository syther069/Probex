import { NextResponse } from 'next/server';
import { apiNetwork } from '@/lib/network-selection';
import { clientIp, rateLimiter } from '@/lib/rate-limit';
import { isWalletAddress, readArcWalletUsdc, serializeArcWalletUsdc } from '@/lib/wallet-balance';

export const dynamic = 'force-dynamic';

/** Each answer is three questions to Arc. A page asks at most every ten seconds and after a trade. */
const perVisitor = rateLimiter(120, 60_000);

export async function GET(req: Request) {
  const address = new URL(req.url).searchParams.get('address') ?? '';
  if (!isWalletAddress(address)) {
    return NextResponse.json({ error: 'Valid wallet address is required' }, { status: 400 });
  }

  if (!perVisitor(clientIp(req))) {
    return NextResponse.json({ error: 'Too many requests. Try again in a minute.' }, { status: 429, headers: { 'Cache-Control': 'private, no-store', 'Retry-After': '60' } });
  }

  try {
    const snapshot = serializeArcWalletUsdc(await readArcWalletUsdc(address, apiNetwork(req.url)));
    return NextResponse.json(snapshot, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    console.error('Wallet USDC balance unavailable:', error);
    return NextResponse.json(
      { error: 'USDC balance is temporarily unavailable' },
      {
        status: 503,
        headers: {
          'Cache-Control': 'private, no-store',
          'Retry-After': '15',
        },
      },
    );
  }
}
