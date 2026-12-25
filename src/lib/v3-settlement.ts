/**
 * Settling V3 markets from the owner's console (mainnet plan 6.3). Nothing runs by itself: the owner requests the result
 * after close, proposes it, and finalizes it after the dispute window. This file reads the chain and says what each market
 * needs, what the owner may propose for a price market, and whether a proposal made by anyone looks right.
 */
import type { Address, PublicClient } from 'viem';
import { termsFromChain, type ChainTerms } from '@/lib/market-terms';
import type { CryptoOracleSpec } from '@/lib/oracle-policy';
import {
  keeperDecision, ownerChoices, readingsAtClose, roundsAtClose, chainlinkCheck, type KeeperDecision, type PriceReadings, type Proposal,
} from '@/lib/price-rule';
import { ORACLE_NO_PRICE, ORACLE_YES_PRICE } from '@/lib/settlement-oracle-abi';
import { ARBITRATION_SECONDS, chainlinkFeed, MARKET_STATE, REQUEST_STATE, type V3Market } from '@/lib/v3-chain';

export type Feeds = Readonly<Record<string, Address>>;
type Reader = Pick<PublicClient, 'readContract'>;

/** Later than this the oracle refuses a proposal, because a dispute would no longer fit before the market is cancelled. */
export const proposeBy = (m: Pick<V3Market, 'voidAfter' | 'liveness' | 'request'>): number => m.voidAfter - (m.request?.liveness ?? m.liveness) - ARBITRATION_SECONDS;
export const disputeEndsAt = (m: Pick<V3Market, 'request'>): number | null => (m.request?.state === REQUEST_STATE.proposed ? m.request.proposedAt + m.request.liveness : null);

export type V3Stage = 'open' | 'request' | 'propose' | 'dispute-window' | 'finalize' | 'disputed' | 'too-late' | 'void' | 'release-dispute' | 'done';

/** Where a market stands and so what the owner does next. The market contract closes itself at its close time. */
export function v3Stage(m: V3Market, now: number): V3Stage {
  if (m.marketState === MARKET_STATE.voided) return m.request?.state === REQUEST_STATE.disputed ? 'release-dispute' : 'done';
  if (m.marketState === MARKET_STATE.resolved) return 'done';
  if (m.marketState === MARKET_STATE.open) return 'open';
  // A proposal nobody disputed can be finalized even after voidAfter, and then the market can no longer be cancelled.
  if (m.oracleState === REQUEST_STATE.proposed) return now >= disputeEndsAt(m)! ? 'finalize' : 'dispute-window';
  if (now >= m.voidAfter) return 'void';
  if (m.oracleState === REQUEST_STATE.disputed) return 'disputed';
  if (now > proposeBy(m)) return 'too-late';
  return m.oracleState === REQUEST_STATE.requested ? 'propose' : 'request';
}

export const marketTerms = (m: Pick<V3Market, 'ancillaryData' | 'resolutionSourceHash' | 'closeTime'>, feeds: Feeds): ChainTerms => termsFromChain(m, Object.keys(feeds));

/** Both Chainlink rounds around close, read now. A failed read throws: nothing is decided on a guess. */
export async function readPrices(client: Reader, feeds: Feeds, spec: CryptoOracleSpec, coingecko: PriceReadings['coingecko']): Promise<PriceReadings> {
  return readingsAtClose(spec, coingecko, await roundsAtClose(chainlinkFeed(client, feeds[spec.symbol]), spec.resolutionTimestamp));
}

export type PriceAdvice = { readings: PriceReadings; decision: KeeperDecision; allowed: Proposal[]; reason: string };

/** What the two prices say, and what the owner may propose by hand. */
export function priceAdvice(readings: PriceReadings, now: number): PriceAdvice {
  return { readings, decision: keeperDecision(readings, now), ...ownerChoices(readings, now) };
}

export const proposalOf = (price: bigint): Proposal => (price === ORACLE_YES_PRICE ? 'YES' : price === ORACLE_NO_PRICE ? 'NO' : 'VOID');

/** `wrong`: dispute it. `check`: a person has to look. `ok`: Chainlink agrees with it. */
export type ProposalCheck = { verdict: 'ok' | 'wrong' | 'check'; text: string };

/**
 * The second look at a proposed result, whoever proposed it (the console, or a stolen proposer key). It reads only the
 * chain, and says `wrong` only when Chainlink clearly contradicts the proposal. It sends nothing: any wallet can dispute
 * on the market page.
 */
export async function checkProposal(client: Reader, feeds: Feeds, m: V3Market): Promise<ProposalCheck> {
  const proposed = proposalOf(m.request!.proposedPrice);
  const terms = marketTerms(m, feeds);
  if (terms.kind === 'event') return { verdict: 'check', text: `${proposed} was proposed. Compare it with the market's source: an event has no price to check against.` };
  if (terms.kind === 'unknown') return { verdict: 'check', text: `${proposed} was proposed, and it cannot be checked: ${terms.reason}.` };
  try {
    const { action, reason } = chainlinkCheck(await readPrices(client, feeds, terms.spec, null), proposed);
    const text = `${reason[0].toUpperCase()}${reason.slice(1)}. Target ${terms.spec.targetPrice}.`;
    return { verdict: action === 'ok' ? 'ok' : action === 'dispute' ? 'wrong' : 'check', text };
  } catch {
    return { verdict: 'check', text: `${proposed} was proposed, and Chainlink could not be read. Reload the page.` };
  }
}
