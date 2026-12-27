import { readFileSync } from 'node:fs';
import { hexToString, type Hex } from 'viem';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { askMessage, askProblem } from '@/lib/listing-ask';
import { buildListing, canOpen, listingChanges, listingInput, toIntent, type ListingInput } from '@/lib/market-listings';
import { launchProblems, V3_DISPUTE_SECONDS, V3_TARGET } from '@/lib/mainnet-launch';
import { termsFromChain } from '@/lib/market-terms';
import { getNetwork } from '@/lib/networks';
import { parseXIntentDisplay, xIntentBadges } from '@/lib/x-intent-display';
import { buildIntentMarket, intentMarketId } from '@/lib/x-intents-publish';
import { splitStatements } from '../../scripts/migration-target.mjs';

const ID = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-12-28T00:00:00Z');
const price: ListingInput = { kind: 'price', symbol: 'BTC', threshold: 150000, closeTime: '2027-01-05T15:00:00.000Z' };
const event: ListingInput = {
  kind: 'event', category: 'POLITICS', question: 'Will OPM report that federal offices are closed?', rule: 'YES if the OPM page says the offices are closed. NO otherwise.',
  ifUnclear: 'NO', sourceName: 'OPM', sourceUrl: 'https://www.opm.gov/status', closeTime: '2027-01-05T15:00:00.000Z', sourceChecked: true,
};
const listing = (input: ListingInput = event, now = NOW) => {
  const built = buildListing(ID, input, now);
  if (!built.ok) throw new Error(built.reasons.join('; '));
  return built.listing;
};
const reasons = (input: ListingInput, now = NOW) => { const b = buildListing(ID, input, now); return b.ok ? '' : b.reasons.join('; '); };
afterEach(() => vi.unstubAllEnvs());

describe('the terms of a listing', () => {
  it('are the terms of the V3 market it becomes, with the same id', () => {
    const l = listing();
    expect(l.marketId).toBe(intentMarketId(ID, 'v3'));
    expect(l.params).toMatchObject({ marketId: l.marketId, closeTime: String(l.closeTime), liveness: String(V3_DISPUTE_SECONDS), allowsEarlyClose: true });
    expect(l.fingerprint).toMatch(/^0x[0-9a-f]{64}$/);
    // The seed is chosen when it opens, so it is not a term.
    expect(l.params).not.toHaveProperty('initialLiquidity');
  });

  it('can be settled: the console reads both kinds back from what goes on chain', () => {
    const feeds = Object.keys(getNetwork('mainnet').chainlinkFeeds);
    for (const [input, kind] of [[price, 'price'], [event, 'event']] as const) {
      const l = listing(input);
      expect(termsFromChain({ ancillaryData: l.params.ancillaryData as Hex, resolutionSourceHash: l.params.resolutionSourceHash as Hex, closeTime: l.closeTime }, feeds)).toMatchObject({ kind, question: l.question });
    }
  });

  it('write the question and the rule of a price market themselves', () => {
    const l = listing(price);
    expect(l.question).toContain('BTC');
    expect(l.question).toContain('at or above $150,000');
    expect(l.rule).toContain('CoinGecko');
    expect(l).toMatchObject({ category: 'CRYPTO', sourceName: 'CoinGecko', sourceUrl: 'https://www.coingecko.com/en/coins/bitcoin' });
    expect(launchProblems(toIntent(l))).toEqual([]);
  });

  it('never say that a listing came from X or that no other venue has it', () => {
    const built = buildIntentMarket(toIntent(listing()), NOW, { target: V3_TARGET, initialLiquidity: 0n });
    const display = parseXIntentDisplay(built.ok ? built.market.analysisJson : null)!;
    expect(display).toMatchObject({ origin: 'calendar', xLean: null, xLeanState: 'unknown', counterCase: null });
    expect(xIntentBadges(display, null).map((b) => b.label)).toEqual(['Probex pick']);
  });

  it.each<[string, ListingInput, RegExp]>([
    ['a coin without a feed on Arc', { ...price, symbol: 'DOGE' }, /only offered on BTC, ETH, SOL, XRP/],
    ['no target', { ...price, threshold: 0 }, /target price/],
    ['a source off the official list', { ...event, sourceUrl: 'https://blog.example.com/x' }, /official-source list/],
    ['a source nobody opened', { ...event, sourceChecked: false }, /Open the source/],
    ['a question that is not one', { ...event, question: 'OPM is closed' }, /question must be one sentence/],
    ['a question and rule that disagree', { ...event, question: 'Will the rate be above 5?', rule: 'YES if the page says it is above 6. NO otherwise.' }, /contradictory threshold/],
    ['a close within 24 hours', { ...event, closeTime: '2026-12-28T23:00:00.000Z' }, /24 hours/],
    ['a close that is not a time', { ...event, closeTime: 'soon' }, /close time/],
    ['a close with seconds', { ...event, closeTime: '2027-01-05T15:00:30.000Z' }, /whole minute/],
  ])('refuse %s', (_, input, why) => expect(reasons(input)).toMatch(why));

  it('do not let the extra hosts of the testnet settings in', () => {
    vi.stubEnv('X_INTENTS_EXTRA_SOURCE_HOSTS', 'blog.example.com');
    expect(reasons({ ...event, sourceUrl: 'https://blog.example.com/x' })).toMatch(/official-source list/);
  });

  it('are read from a form or a pasted file field by field, and nothing else is kept', () => {
    expect(listingInput({ ...event, params: 'x', status: 'opened' })).toEqual(event);
    expect(listingInput({ ...price, threshold: '150000', question: 'Mine?' })).toEqual(price);
    for (const bad of [null, [], 'x', { kind: 'word_watch' }, { ...event, category: 'NOPE' }, { ...event, question: 7 }]) expect(listingInput(bad)).toBeNull();
  });

  it('are the same when they are built again later, and a difference is named', () => {
    const l = listing();
    expect(listingChanges(l, new Date('2027-01-03T00:00:00Z'))).toEqual([]);
    expect(listingChanges({ ...l, rule: `${l.rule} Or not.` }, NOW)).toEqual(expect.arrayContaining(['termsHash', 'ancillaryData']));
    // A setting that changed since: the bond a disputer pays is part of what goes on chain.
    vi.stubEnv('ARCSIGNAL_V2_DISPUTE_BOND_USDC', '75');
    expect(listingChanges(l, NOW)).toEqual(['proposerBond']);
  });

  it('can be opened until 24 hours before the close', () => {
    const l = { ...listing(), status: 'listed' as const };
    const at = (iso: string) => Date.parse(iso) / 1000;
    expect(canOpen(l, at('2027-01-04T14:59:59Z'))).toBe(true);
    expect(canOpen(l, at('2027-01-04T15:00:01Z'))).toBe(false);
    expect(canOpen({ ...l, status: 'withdrawn' }, at('2026-12-29T00:00:00Z'))).toBe(false);
    expect(canOpen({ ...l, status: 'opened' }, at('2026-12-29T00:00:00Z'))).toBe(false);
  });
});

describe('the text a wallet signs to ask', () => {
  const l = listing();
  const wallet = '0x00000000000000000000000000000000000000AB';
  it('names the listing, its terms, the wallet and the time, and says it is free', () => {
    const text = askMessage(l, wallet, NOW.toISOString());
    for (const part of [l.question, l.marketId, l.fingerprint, wallet, NOW.toISOString(), 'free', 'not a transaction']) expect(text).toContain(part);
    expect(hexToString(l.params.ancillaryData as Hex)).toContain(l.question);
  });
  it('is good for 10 minutes', () => {
    const after = (ms: number) => askProblem(NOW.toISOString(), new Date(NOW.getTime() + ms));
    expect(after(0)).toBeNull();
    expect(after(9 * 60_000)).toBeNull();
    expect(after(11 * 60_000)).toMatch(/too old/);
    expect(after(-2 * 60_000)).toMatch(/clock/);
    for (const bad of ['', 'yesterday', '2026-12-28', NOW.toString()]) expect(askProblem(bad, NOW)).toMatch(/time/);
  });
});

describe('migration 020', () => {
  const statements = (splitStatements(readFileSync('db/migrations/020_market_listings.sql', 'utf8')) as string[]).map((s) => s.replace(/\s+/g, ' ').toLowerCase());
  const table = (name: string) => statements.find((s) => s.startsWith(`create table if not exists ${name} `)) ?? '';
  it('only adds tables of its own, and never names an X Intents table', () => {
    expect(statements.join(' ')).not.toMatch(/x_intents|drop table|alter table|truncate|delete from/);
  });
  it('keeps listings of Arc mainnet only, once per market id and live question', () => {
    expect(table('market_listings')).toContain('chain_id bigint not null check (chain_id = 5042)');
    expect(table('market_listings')).toContain('market_id text not null unique');
    expect(statements).toContainEqual(expect.stringMatching(/create unique index .* \(lower\(question\)\) where status in \('listed', 'opened'\)/));
  });
  it('freezes the terms: a row can only change its status, and never go back', () => {
    const trigger = statements.find((s) => s.includes('returns trigger')) ?? '';
    const columns = [...table('market_listings').matchAll(/(?:\(|, )([a-z_]+) (?:uuid|text|bigint|jsonb|boolean|double precision|timestamptz)/g)].map((m) => m[1]);
    expect(columns.length).toBeGreaterThan(15);
    // Everything except these two is compared as one row, so a column added later is frozen as well.
    expect(trigger).toContain("to_jsonb(new) - 'status' - 'opened_at' <> to_jsonb(old) - 'status' - 'opened_at'");
    expect(trigger).toContain("old.status <> 'listed'");
    expect(statements).toContainEqual(expect.stringMatching(/create trigger .* before update or delete on market_listings/));
  });
  it('counts a wallet once per listing', () => {
    expect(table('listing_requests')).toContain('primary key (market_id, wallet)');
    expect(table('listing_requests')).toContain('references market_listings(market_id)');
  });
});
