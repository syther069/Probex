import { createPublicClient, http } from 'viem';
import { indexTarget } from '@/lib/market-index-targets';
import { refreshMarkets } from '@/lib/market-indexer';
import type { NetworkId } from '@/lib/networks';
import { queueMismatch } from './action-gate';

const UPDATE = 'press Update site.';

/** After a settlement action: writes the market's new state to the index the public pages read. Returns what to tell the owner. */
export async function showOnSite(network: NetworkId, market: string, txHash: string): Promise<string> {
  const target = queueMismatch(network) ? null : indexTarget(network);
  if (!target) return `The public pages were not updated: ${UPDATE}`;
  try {
    const { known } = await refreshMarkets(target, { market, txHash });
    return known ? 'The public pages show it within a minute.' : `The site does not list this market yet: ${UPDATE}`;
  } catch (error) {
    console.error('The market could not be refreshed on the site:', error instanceof Error ? error.message : String(error));
    return `The public pages could not be updated: ${UPDATE}`;
  }
}

/**
 * The chain time up to which the site has read trades and other events, in seconds. Null when nothing was read yet or the
 * chain cannot say. When a row was written says nothing about this: an update can stop halfway.
 */
export async function siteDataTime(network: NetworkId): Promise<number | null> {
  const target = queueMismatch(network) ? null : indexTarget(network);
  if (!target) return null;
  const [state] = await target.sql()`select last_block from sync_state where id = ${target.syncId}`;
  const block = state ? BigInt(String(state.last_block)) : 0n;
  if (block < target.deploymentBlock) return null;
  const client = createPublicClient({ chain: target.chain, transport: http(target.rpcUrl, { retryCount: 1, retryDelay: 250, timeout: 5_000 }) });
  return Number((await client.getBlock({ blockNumber: block })).timestamp);
}
