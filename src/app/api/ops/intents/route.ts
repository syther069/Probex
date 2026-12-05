import { NextResponse } from 'next/server';
import { activeArcNetwork } from '@/lib/arc-network';
import { arcChain } from '@/lib/contracts';
import { authorizeOpsRequest } from '@/lib/ops-auth';
import { listIntents } from '@/lib/x-intents-store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** X Intents on this network, newest first, plus which network it is so the page can show the mainnet banner. */
export async function GET(request: Request) {
  const denied = authorizeOpsRequest(request);
  if (denied) return denied;
  try {
    const intents = await listIntents(arcChain.id, { limit: 300 });
    return NextResponse.json({ intents, chainId: arcChain.id, testnet: activeArcNetwork.testnet });
  } catch {
    return NextResponse.json({ error: 'Intents are unavailable. Has migration 014 been applied?' }, { status: 503 });
  }
}
