/**
 * How a V3 price market is settled (mainnet plan 6.3). The owner's console uses this one file for both the proposal and the
 * second look at it, so the second look can never call a result wrong that the console let the owner propose.
 *
 * Two sources: the CoinGecko price at close, which is what the market's rule names, and the Chainlink feed on Arc. A
 * result is read from them only when both say the same thing and neither is near the target. Otherwise the owner decides.
 *
 * A Chainlink feed writes a round only when the price has moved by its deviation, or once a day. So the round before
 * close and the first round after it are both read: the price at close lies between them, give or take one deviation.
 */
export type Result = 'YES' | 'NO';
export type Proposal = Result | 'VOID';

export type FeedRound = { roundId: bigint; price: number; updatedAt: number };
export type PriceReadings = {
  symbol: string;
  /** YES when the price is at or above this. */
  target: number;
  closeTime: number;
  /** How long after close the CoinGecko price may still have been taken. */
  maxDelaySeconds: number;
  coingecko: { price: number; observedAt: number } | null;
  before: FeedRound | null;
  after: FeedRound | null;
};

/** Deviation thresholds of the Chainlink feeds on Arc mainnet (Chainlink's feed list, read 2026-12-24). */
const FEED_DEVIATION: Record<string, number> = { BTC: 0.001, ETH: 0.005, SOL: 0.005, XRP: 0.005 };
const HEARTBEAT_SECONDS = 86_400;
const HEARTBEAT_GRACE_SECONDS = 600;
/** A feed writes at least once a day, so the first round after close comes within this. A later one says nothing about close. */
export const FIRST_ROUND_LIMIT_SECONDS = HEARTBEAT_SECONDS + 7_200;

/**
 * How far from the target, as a share of it, a price must be to count as clear: twice the feed's deviation and at least
 * 0.5%. On 2026-12-24 the largest single move in the last 40 rounds of each feed was about twice its deviation.
 */
export function reviewBand(symbol: string): number | null {
  const deviation = FEED_DEVIATION[symbol.toUpperCase()];
  return deviation === undefined ? null : Math.max(0.005, 2 * deviation);
}

export function sideOf(price: number, target: number, band: number): Result | 'CLOSE' {
  if (price >= target * (1 + band)) return 'YES';
  return price <= target * (1 - band) ? 'NO' : 'CLOSE';
}

/** What the rule says for one price, with no band: YES at or above the target. */
const plainResult = (price: number, target: number): Result => (price >= target ? 'YES' : 'NO');
const opposite = (r: Result): Result => (r === 'YES' ? 'NO' : 'YES');

export function chainlinkVerdict(r: PriceReadings): { verdict: Result | 'UNCLEAR'; reason: string } {
  const unclear = (reason: string) => ({ verdict: 'UNCLEAR' as const, reason });
  const band = reviewBand(r.symbol);
  if (band === null) return unclear(`there is no Chainlink feed for ${r.symbol}`);
  if (!r.before || r.before.updatedAt >= r.closeTime) return unclear('there is no Chainlink price from before close');
  if (r.closeTime - r.before.updatedAt > HEARTBEAT_SECONDS + HEARTBEAT_GRACE_SECONDS) return unclear('the Chainlink feed had stopped before close');
  if (!r.after || r.after.updatedAt < r.closeTime) return unclear('there is no Chainlink price from after close yet');
  if (r.after.updatedAt - r.closeTime > FIRST_ROUND_LIMIT_SECONDS) return unclear('the first Chainlink price after close came too late');
  const [before, after] = [sideOf(r.before.price, r.target, band), sideOf(r.after.price, r.target, band)];
  if (before === 'CLOSE' || after === 'CLOSE') return unclear(`Chainlink is within ${band * 100}% of the target around close`);
  if (before !== after) return unclear('Chainlink crossed the target around close');
  return { verdict: after, reason: `Chainlink was at ${r.before.price} before and ${r.after.price} after close` };
}

/** The recorded CoinGecko price, only when it was taken inside [close, close + maxDelay]. */
function coingeckoAtClose(r: PriceReadings): number | null {
  if (!r.coingecko || !(r.coingecko.price > 0)) return null;
  const late = r.coingecko.observedAt - r.closeTime;
  return late >= 0 && late <= r.maxDelaySeconds ? r.coingecko.price : null;
}

/** True while the first Chainlink round after close has not come but still can. */
const firstRoundMayCome = (r: PriceReadings, now: number) => !r.after && now - r.closeTime <= FIRST_ROUND_LIMIT_SECONDS;

export type KeeperDecision =
  | { action: 'propose'; result: Result; reason: string }
  | { action: 'wait' | 'review'; reason: string };

/** What the two prices decide by themselves. `review` means the owner has to decide by hand. */
export function keeperDecision(r: PriceReadings, now: number): KeeperDecision {
  if (now < r.closeTime) return { action: 'wait', reason: 'the market has not closed yet' };
  const price = coingeckoAtClose(r);
  if (price === null) {
    return now - r.closeTime < r.maxDelaySeconds
      ? { action: 'wait', reason: 'waiting for the CoinGecko price at close' }
      : { action: 'review', reason: 'no CoinGecko price was recorded at close' };
  }
  if (firstRoundMayCome(r, now)) return { action: 'wait', reason: 'waiting for the first Chainlink price after close' };
  const chainlink = chainlinkVerdict(r);
  if (chainlink.verdict === 'UNCLEAR') return { action: 'review', reason: chainlink.reason };
  const side = sideOf(price, r.target, reviewBand(r.symbol)!);
  if (side === 'CLOSE') return { action: 'review', reason: `CoinGecko was at ${price}, too close to ${r.target}` };
  if (side !== chainlink.verdict) return { action: 'review', reason: `CoinGecko was at ${price} and disagrees with Chainlink: ${chainlink.reason}` };
  return { action: 'propose', result: side, reason: `CoinGecko was at ${price}. ${chainlink.reason}. Target ${r.target}` };
}

/**
 * What the owner may propose for a price market. YES or NO is refused when Chainlink clearly says the opposite, and when
 * the recorded CoinGecko price says the opposite. When the two clearly disagree, only a cancel is left. When both clearly
 * agree a cancel is refused, because the market has a result.
 */
export function ownerChoices(r: PriceReadings, now: number): { allowed: Proposal[]; reason: string } {
  if (now < r.closeTime) return { allowed: [], reason: 'the market has not closed yet' };
  if (firstRoundMayCome(r, now)) return { allowed: [], reason: 'the first Chainlink price after close has not come yet; it can take up to 26 hours' };
  const { verdict, reason } = chainlinkVerdict(r);
  const price = coingeckoAtClose(r);
  const refused = new Set<Proposal>();
  if (verdict !== 'UNCLEAR') refused.add(opposite(verdict));
  if (price !== null) refused.add(opposite(plainResult(price, r.target)));
  if (keeperDecision(r, now).action === 'propose') refused.add('VOID');
  const says = price === null ? 'no CoinGecko price was recorded at close' : `CoinGecko was at ${price}`;
  return { allowed: (['YES', 'NO', 'VOID'] as const).filter((c) => !refused.has(c)), reason: `${says}; ${reason}` };
}

/** The second look at a proposed result. It says `dispute` only when both Chainlink rounds clearly contradict it. */
export function chainlinkCheck(r: PriceReadings, proposed: Proposal): { action: 'ok' | 'dispute' | 'alert'; reason: string } {
  const { verdict, reason } = chainlinkVerdict(r);
  if (proposed === 'VOID') return { action: 'alert', reason: `a cancel was proposed; ${reason}` };
  if (verdict === 'UNCLEAR') return { action: 'alert', reason: `the proposal cannot be checked: ${reason}` };
  return verdict === proposed ? { action: 'ok', reason } : { action: 'dispute', reason: `${proposed} was proposed but ${reason}` };
}

export type RoundReader = { latest(): Promise<FeedRound>; round(roundId: bigint): Promise<FeedRound> };

const PHASE_OFFSET = 1n << 64n;

/**
 * The last round before close and the first round at or after it. Rounds never change, so this gives the same answer
 * whenever it runs. Binary search over the current phase of the feed. The two rounds are next to each other and both were
 * read, so an out-of-order timestamp elsewhere cannot slip in. A failed read throws: nothing is decided on a guess.
 */
export async function roundsAtClose(feed: RoundReader, closeTime: number): Promise<{ before: FeedRound | null; after: FeedRound | null }> {
  const usable = (r: FeedRound): FeedRound => {
    if (!(r.price > 0) || !Number.isFinite(r.price) || !(r.updatedAt > 0)) throw new Error('The Chainlink feed returned a round that is not usable');
    return r;
  };
  const latest = usable(await feed.latest());
  if (latest.updatedAt < closeTime) return { before: latest, after: null };
  const first = (latest.roundId / PHASE_OFFSET) * PHASE_OFFSET + 1n;
  let after = latest;
  let before: FeedRound | null = null;
  while (after.roundId > (before ? before.roundId + 1n : first)) {
    const low = before ? before.roundId + 1n : first;
    const middle = usable(await feed.round(low + (after.roundId - low) / 2n));
    if (middle.updatedAt >= closeTime) after = middle; else before = middle;
  }
  return { before, after };
}

/** The inputs of the rule, from a market's price terms. */
export function readingsAtClose(
  spec: { symbol: string; targetPrice: number; resolutionTimestamp: number; maxObservationDelaySeconds: number },
  coingecko: PriceReadings['coingecko'],
  rounds: Pick<PriceReadings, 'before' | 'after'>,
): PriceReadings {
  return {
    symbol: spec.symbol, target: spec.targetPrice, closeTime: spec.resolutionTimestamp, maxDelaySeconds: spec.maxObservationDelaySeconds,
    coingecko, before: rounds.before, after: rounds.after,
  };
}
