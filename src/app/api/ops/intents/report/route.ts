import { NextResponse } from 'next/server';
import { activeArcNetwork } from '@/lib/arc-network';
import { arcChain } from '@/lib/contracts';
import { authorizeOpsRequest } from '@/lib/ops-auth';
import { buildIntentReport } from '@/lib/x-intents-report';
import { loadReportInput } from '@/lib/x-intents-report-store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const WINDOWS = new Set([7, 30, 90]);

/** X Intents performance report for /ops/intents/report (V2 Stage E). Read-only; this network only. */
export async function GET(request: Request) {
  const denied = authorizeOpsRequest(request);
  if (denied) return denied;
  const asked = Number(new URL(request.url).searchParams.get('days'));
  const days = WINDOWS.has(asked) ? asked : 30;
  try {
    const input = await loadReportInput(arcChain.id, activeArcNetwork.testnet, days);
    return NextResponse.json(buildIntentReport(input));
  } catch {
    return NextResponse.json({ error: 'The report is unavailable right now.' }, { status: 503 });
  }
}
