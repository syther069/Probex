import { randomUUID } from 'node:crypto';
import { insertListing, listingsOn, markOpened, questionTaken, readListingById, withdrawListing } from '@/lib/listing-store';
import { seedProblem, V3_TARGET } from '@/lib/mainnet-launch';
import { buildListing, canOpen, listingChanges, listingInput, listingProblems, toIntent, type Listing, type ListingInput, type ListingTerms } from '@/lib/market-listings';
import { getNetwork, type NetworkId } from '@/lib/networks';
import { creationPayloads } from './action-store';
import { ActionRefused, type ActionHandler, type Payload } from './action-types';
import { assertCanCreate, createSigned, isOnArc } from './mainnet-creation';
import { assertUnchanged, builtMarkets, marketSummary } from './queue-actions';
import { usdcParam } from './views';

/**
 * Listings (plan of 27 December 2026): publish the terms of a future mainnet market, take a listing back, and open one on
 * Arc. Publishing and taking back change one row and send nothing. Opening is the V3 creation of mainnet-creation.ts with
 * all its limits. One approval opens one listing.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TAKEN = 'The same question is already listed or already a market';
const done = (message: string) => ({ status: 'done' as const, message });
const isoTime = (seconds: number) => new Date(seconds * 1000).toISOString();

function requireListings(network: NetworkId): void {
  if (network !== 'mainnet') throw new ActionRefused('Listings are only for Arc mainnet', 400);
  if (getNetwork(network).status !== 'live') throw new ActionRefused('Arc mainnet is in prelaunch; listings are off', 503);
  if (!listingsOn()) throw new ActionRefused('ENABLE_MAINNET_LISTINGS is not true', 503);
}

/** The listing, while nothing has happened to it yet. */
async function listedRow(id: unknown): Promise<Listing> {
  const row = typeof id === 'string' && UUID.test(id) ? await readListingById(id) : null;
  if (!row) throw new ActionRefused('Listing not found', 400);
  if (row.status !== 'listed') throw new ActionRefused(row.status === 'opened' ? 'This listing was already opened' : 'This listing was withdrawn');
  return row;
}

async function published(id: string, input: ListingInput): Promise<{ listing: ListingTerms; payload: Payload }> {
  const built = buildListing(id, input, new Date());
  if (!built.ok) throw new ActionRefused('This listing cannot be published.', 400, { reasons: built.reasons });
  const { listing } = built;
  if (await questionTaken(listing.question, listing.marketId)) throw new ActionRefused(TAKEN);
  return { listing, payload: { id, terms: { ...input }, marketId: listing.marketId, fingerprint: listing.fingerprint } };
}

const termsInput = (value: unknown): ListingInput => {
  const input = listingInput(value);
  if (!input) throw new ActionRefused('The listing is not complete: fill in every field', 400);
  return input;
};

const publishListing: ActionHandler = {
  waits: false,
  async prepare(network, input) {
    requireListings(network);
    const { listing: l, payload } = await published(randomUUID(), termsInput(input));
    return {
      payload,
      summary: [
        ['Question', l.question], ['Rule', l.rule], ['If unclear', l.ifUnclear], ['Source', `${l.sourceName} (${l.sourceUrl})`], ['Closes', isoTime(l.closeTime)],
        ['Trading stops', isoTime(l.closeTime - Number(l.params.tradingCutoff))], ['Time to dispute', `${Number(l.params.liveness) / 3600} hours`],
        ...(l.kind === 'event' ? [['Source checked by you', 'It is official, and it publishes exactly this result at the close time'] as [string, string]] : []),
        ['Terms fingerprint', l.fingerprint], ['On Arc', 'Nothing is created. These terms can never be changed, only withdrawn'],
      ],
    };
  },
  target: (p) => `listing:${String(p.id)}`,
  async run(network, payload) {
    requireListings(network);
    if (typeof payload.id !== 'string' || !UUID.test(payload.id)) throw new ActionRefused('Invalid listing id', 400);
    const { listing, payload: current } = await published(payload.id, termsInput(payload.terms));
    assertUnchanged(payload, current, 'The listing or a setting behind it');
    try {
      await insertListing(listing);
    } catch (error) {
      if ((error as { code?: string } | null)?.code === '23505') throw new ActionRefused(TAKEN);
      throw new ActionRefused('The listing could not be saved. Try again.', 503);
    }
    return done('Published. It is on the Markets page, marked "Not open for trading yet".');
  },
};

const takeBackListing: ActionHandler = {
  waits: false,
  async prepare(network, input) {
    requireListings(network);
    const l = await listedRow(input.id);
    // An opening whose send was unclear may have landed, or still can. That market must keep its page.
    if ((await creationPayloads(network)).some((p) => p.id === l.id)) throw new ActionRefused('The last opening of this listing has an unclear result. Use Open on Arc to check it, or wait 24 hours.');
    if (await isOnArc(l.marketId)) throw new ActionRefused('The market of this listing is already on Arc. Use Open on Arc to record it.');
    return { payload: { id: l.id }, summary: [['Withdraw', l.question], ['Its page', 'Will no longer be found']] };
  },
  target: (p) => `listing:${String(p.id)}`,
  async run(network, payload) {
    const { payload: current } = await takeBackListing.prepare(network, payload);
    if (!await withdrawListing(String(current.id))) throw new ActionRefused('This listing was already opened or withdrawn');
    return done('Withdrawn. It is no longer on the site.');
  },
};

/** Every check an opening needs, on the stored row: the frozen terms, the time left, the launch rules and the live limits. */
async function openable(network: NetworkId, id: unknown, seed: bigint): Promise<{ listing: Listing; payload: Payload; summary: [string, string][] }> {
  requireListings(network);
  const problem = seedProblem(seed);
  if (problem) throw new ActionRefused(`The seed ${problem}`, 400);
  const listing = await listedRow(id);
  const now = new Date();
  const changes = listingChanges(listing, now);
  if (changes.length) throw new ActionRefused(`The terms that would go to Arc differ from the published ones: ${changes.join(', ')}. Nothing was sent.`);
  const intent = toIntent(listing);
  const { creator, onChain } = await assertCanCreate([intent], seed);
  if (!onChain) {
    if (!canOpen(listing, now.getTime() / 1000)) throw new ActionRefused('Too little trading time is left: a market must open at least 24 hours before it closes');
    const problems = listingProblems(listing);
    if (problems.length) throw new ActionRefused('This market is not allowed on mainnet at launch.', 409, { reasons: problems });
    if (await questionTaken(listing.question, listing.marketId)) throw new ActionRefused(TAKEN);
  }
  const markets = builtMarkets([intent], { target: V3_TARGET, initialLiquidity: seed, reconcile: onChain }, now);
  return {
    listing,
    payload: { id: listing.id, fingerprint: listing.fingerprint, seedUnits: seed.toString(), markets },
    summary: [
      ...marketSummary(markets, seed.toString()), ['Terms fingerprint', listing.fingerprint], ['Paid by', creator],
      ['Creates', onChain ? 'Nothing: already on chain, only recorded' : 'A real market on Arc mainnet with real USDC'],
    ],
  };
}

const openListing: ActionHandler = {
  waits: true,
  async prepare(network, input) {
    requireListings(network);
    const seed = usdcParam(typeof input.seed === 'string' ? input.seed : undefined);
    if (seed === null) throw new ActionRefused('The seed must be an amount in USDC, such as 10', 400);
    const { payload, summary } = await openable(network, input.id, seed);
    return { payload, summary };
  },
  target: (p) => `listing:${String(p.id)}`,
  async run(network, payload, sent) {
    const started = Date.now();
    const { listing, payload: current } = await openable(network, payload.id, BigInt(String(payload.seedUnits)));
    assertUnchanged(payload, current, 'The listing');
    return createSigned([toIntent(listing)], payload, sent, started, {
      // Read again right before sending: what goes out must still be what was published.
      problems: () => [...listingProblems(listing), ...listingChanges(listing, new Date())],
      markPublished: () => markOpened(listing.id),
      // It stays listed, so it can be tried again. The reason is in the list of actions.
      markFailed: async () => 1,
      notCreated: 'Not opened', again: 'Press Open on Arc',
    });
  },
};

export const LISTING_HANDLERS: Record<string, ActionHandler> = {
  'listing.publish': publishListing,
  'listing.withdraw': takeBackListing,
  'listing.open': openListing,
};
