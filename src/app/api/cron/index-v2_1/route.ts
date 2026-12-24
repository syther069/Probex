import { v2_1IndexTarget } from '@/lib/market-index-targets';
import { syncMarkets } from '@/lib/market-indexer';

/**
 * V2.1 indexer (rebuild plan Phase 4), one step per call. Its markets are the rows with a trading cutoff; index-v2 skips
 * them. Needs migration 013 (trading_cutoff, closed_early_at) and NEXT_PUBLIC_ENABLE_V2_1. Nothing calls it on a
 * schedule: the owner console runs the same indexer.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

const sync = (request: Request) => syncMarkets(request, v2_1IndexTarget(), 'Probex V2.1 is not deployed/configured or not enabled');
export async function GET(request: Request) { return sync(request); }
export async function POST(request: Request) { return sync(request); }
