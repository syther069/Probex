/**
 * Listings in the mainnet database (db/migrations/020_market_listings.sql). Server only. Every query names the mainnet
 * database itself, so no other network's data can be read or written here.
 */
import { getSql } from '@/lib/db';
import { DAY_SECONDS, type Listing, type ListingParams, type ListingTerms } from '@/lib/market-listings';

type Row = Record<string, unknown>;
const db = () => getSql('mainnet');

/** Off unless ENABLE_MAINNET_LISTINGS=true: then nothing is read, stored or shown. */
export const listingsOn = (env: NodeJS.ProcessEnv = process.env): boolean => env.ENABLE_MAINNET_LISTINGS?.trim() === 'true';

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
function toListing(r: Row): Listing {
  return {
    id: String(r.id), marketId: String(r.market_id) as Listing['marketId'], status: r.status as Listing['status'], kind: r.kind as Listing['kind'], category: r.category as Listing['category'],
    question: String(r.question), rule: String(r.rule), ifUnclear: String(r.if_unclear), sourceName: String(r.source_name), sourceUrl: String(r.source_url),
    symbol: r.symbol === null ? null : String(r.symbol), threshold: r.threshold === null ? null : Number(r.threshold), closeTime: Number(r.close_time),
    sourceChecked: r.source_checked === true, params: r.params as ListingParams, fingerprint: String(r.fingerprint) as Listing['fingerprint'],
    createdAt: iso(r.created_at) ?? '', openedAt: iso(r.opened_at),
  };
}

export async function insertListing(l: ListingTerms): Promise<void> {
  await db()`insert into market_listings (id, chain_id, market_id, kind, category, question, rule, if_unclear, source_name, source_url, symbol, threshold, close_time, source_checked, params, fingerprint)
    values (${l.id}, 5042, ${l.marketId}, ${l.kind}, ${l.category}, ${l.question}, ${l.rule}, ${l.ifUnclear}, ${l.sourceName}, ${l.sourceUrl}, ${l.symbol}, ${l.threshold},
      ${l.closeTime}, ${l.sourceChecked}, ${JSON.stringify(l.params)}::jsonb, ${l.fingerprint})`;
}

export async function readListingById(id: string): Promise<Listing | null> {
  const [row] = await db()`select * from market_listings where id = ${id}`;
  return row ? toListing(row) : null;
}

export async function readListing(marketId: string): Promise<Listing | null> {
  const [row] = await db()`select * from market_listings where market_id = ${marketId.toLowerCase()}`;
  return row ? toListing(row) : null;
}

/** What the Markets page shows: listings that can still be opened, the one that closes first on top. */
export async function publicListings(nowSeconds: number, limit = 50): Promise<Listing[]> {
  const rows = await db()`select * from market_listings where status = 'listed' and close_time >= ${nowSeconds + DAY_SECONDS} order by close_time, id limit ${limit}`;
  return rows.map(toListing);
}

/** Every listing with how many wallets asked for it. For the console only: the number is never public. */
export async function consoleListings(limit = 100): Promise<(Listing & { requests: number })[]> {
  const rows = await db()`select l.*, (select count(*)::int from listing_requests r where r.market_id = l.market_id) as requests
    from market_listings l order by (l.status = 'listed') desc, requests desc, l.created_at desc limit ${limit}`;
  return rows.map((r) => ({ ...toListing(r), requests: Number(r.requests) }));
}

/** Another live listing or an unfinished market already asks this question. */
export async function questionTaken(question: string, ownMarketId: string): Promise<boolean> {
  const [row] = await db()`select
    exists (select 1 from market_listings where lower(question) = lower(${question}) and status in ('listed', 'opened') and market_id <> ${ownMarketId})
    or exists (select 1 from markets_index where chain_id = 5042 and lower(question) = lower(${question}) and not resolved and market_id <> ${ownMarketId}) as taken`;
  return row?.taken === true;
}

export async function markOpened(id: string): Promise<number> {
  return (await db()`update market_listings set status = 'opened', opened_at = now() where id = ${id} and status = 'listed' returning id`).length;
}

export async function withdrawListing(id: string): Promise<number> {
  return (await db()`update market_listings set status = 'withdrawn' where id = ${id} and status = 'listed' returning id`).length;
}

/** Wallets are free to make, so these keep a flood from filling the database. They are not a proof of real interest. */
export const ASK_LIMITS = { perWalletPerDay: 20, perListing: 2_000, allPerDay: 5_000 } as const;

/** Stores one request. `full` when a limit is reached; asking twice changes nothing. */
export async function saveRequest(marketId: string, wallet: string): Promise<'saved' | 'already' | 'full'> {
  const from = wallet.toLowerCase();
  const [row] = await db()`with added as (
      insert into listing_requests (market_id, wallet)
      select ${marketId}, ${from}
      where (select count(*) from listing_requests where wallet = ${from} and asked_at > now() - interval '1 day') < ${ASK_LIMITS.perWalletPerDay}
        and (select count(*) from listing_requests where market_id = ${marketId}) < ${ASK_LIMITS.perListing}
        and (select count(*) from listing_requests where asked_at > now() - interval '1 day') < ${ASK_LIMITS.allPerDay}
      on conflict (market_id, wallet) do nothing returning 1
    ) select exists (select 1 from added) as saved, exists (select 1 from listing_requests where market_id = ${marketId} and wallet = ${from}) as already`;
  return row?.saved ? 'saved' : row?.already ? 'already' : 'full';
}
