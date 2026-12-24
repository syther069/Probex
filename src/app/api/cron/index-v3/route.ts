import { v3IndexTarget } from '@/lib/market-index-targets';
import { syncMarkets } from '@/lib/market-indexer';

/**
 * V3 indexer (mainnet plan PR 13), one step per call. It only reads the chain, so it also runs while mainnet is in
 * prelaunch. Skips until the network's market version is v3 and its factory and start block are set. Nothing calls it on
 * a schedule: the owner console runs the same indexer.
 */
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

const sync = (request: Request) => syncMarkets(request, v3IndexTarget(), 'The V3 market contracts are not configured on this network');
export async function GET(request: Request) { return sync(request); }
export async function POST(request: Request) { return sync(request); }
