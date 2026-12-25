import { createPublicClient, http, type PublicClient } from 'viem';
import type { ChainTerms } from '@/lib/market-terms';
import { getNetwork, type NetworkId } from '@/lib/networks';
import { serverRpcUrl } from '@/lib/networks-server';
import { getCloseObservation } from '@/lib/v2-settlement-store';
import { readUnsettledMarkets, REQUEST_STATE, type V3Market } from '@/lib/v3-chain';
import { checkProposal, marketTerms, v3Stage, type ProposalCheck, type V3Stage } from '@/lib/v3-settlement';
import type { SettlementRow } from './settlement-queue';

/**
 * The V3 settlement queue (mainnet plan 6.3). It comes from the chain, so a proposal shows here even when the site's index
 * is old; the index only adds the texts. Nothing runs by itself: the second look at a proposal happens when this is opened.
 */
export type V3QueueRow = {
  market: V3Market;
  stage: V3Stage;
  terms: ChainTerms;
  /** What the site has indexed about it. Null until "Update site" has seen the market. */
  indexed: SettlementRow | null;
  /** The second look at a proposed result. */
  check: ProposalCheck | null;
  /** Price markets that wait for a result: the saved CoinGecko price at close, or null when there is none yet. */
  closingPrice: number | null;
};

/** What to do first: a proposal can only be disputed while its window is open. */
export const V3_STAGES: readonly (readonly [Exclude<V3Stage, 'done'>, string])[] = [
  ['dispute-window', 'Proposed: check now, while it can be disputed'],
  ['propose', 'Waiting for a result'],
  ['request', 'Closed, not requested yet'],
  ['finalize', 'Ready to finalize'],
  ['void', 'Past the void time'],
  ['release-dispute', 'Cancelled with an open dispute'],
  ['disputed', 'Disputed'],
  ['too-late', 'Too late to propose'],
  ['open', 'Still open, next to close first'],
];

export async function readV3Queue(network: NetworkId, indexed: SettlementRow[]): Promise<{ now: number; rows: V3QueueRow[] }> {
  const { chain, markets: { factory }, chainlinkFeeds } = getNetwork(network);
  if (!factory) throw new Error('The market factory is not configured');
  const client = createPublicClient({ chain, transport: http(serverRpcUrl(network), { retryCount: 2, retryDelay: 250, timeout: 8_000 }) }) as PublicClient;
  const { now, markets } = await readUnsettledMarkets(client, factory);
  const byAddress = new Map(indexed.map((r) => [r.marketAddress.toLowerCase(), r]));
  // The market keeps saying "disputed" after its request was closed, so the stage decides what is finished.
  const waiting = markets.map((market) => ({ market, stage: v3Stage(market, now) })).filter((m) => m.stage !== 'done');
  const rows = await Promise.all(waiting.map(async ({ market, stage }): Promise<V3QueueRow> => {
    const terms = marketTerms(market, chainlinkFeeds);
    const waits = terms.kind === 'price' && (stage === 'request' || stage === 'propose');
    return {
      market, stage, terms, indexed: byAddress.get(market.address.toLowerCase()) ?? null,
      check: market.request?.state === REQUEST_STATE.proposed ? await checkProposal(client, chainlinkFeeds, market) : null,
      closingPrice: waits ? (await getCloseObservation(market.marketId).catch(() => null))?.price ?? null : null,
    };
  }));
  return { now, rows: rows.sort((a, b) => a.market.closeTime - b.market.closeTime) };
}
