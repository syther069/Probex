/**
 * How this site's own server reaches the Rust server. The browser never learns the address. While mainnet is closed in the code
 * (networks.ts) the only address there can be is one on this computer, for the development server (exchange/local.ts). Once it is
 * open, EXCHANGE_URL names the server and EXCHANGE_SITE_SECRET proves that our site asks. Server only: never in the browser, a log
 * or an error.
 */
import { after } from 'next/server';
import { getNetwork } from '@/lib/networks';
import { exchangeLocal } from './local';
import { readActivity, readMessages, type Activity, type SupportMessage } from './desk';
import { readAnalytics, readHealth, readMarket, readMarkets, type ExchangeHealth, type ExchangeMarket, type ExchangeNumbers } from './types';

const HERE = new Set(['127.0.0.1', 'localhost', '[::1]']);
const TIMEOUT_MS = 12_000;
/** The server answers a request to finish its work after about 50 seconds at the latest. */
export const WORK_SECONDS = 55;

type Target = { origin: string; secret: string | null };

/** The server of the open mainnet: https, nothing but a host, and only together with a secret. Anything else is no server. */
function remote(): Target | null {
  const { status, exchange } = getNetwork('mainnet');
  if (status !== 'live' || !exchange) return null;
  const value = process.env.EXCHANGE_URL?.trim(); const secret = process.env.EXCHANGE_SITE_SECRET?.trim() ?? '';
  if (!value || !URL.canParse(value) || !/^[\x21-\x7e]{32,}$/.test(secret)) return null;
  const url = new URL(value);
  const onlyHost = url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password;
  return url.protocol === 'https:' && onlyHost ? { origin: url.origin, secret } : null;
}

function target(): Target | null {
  if (!exchangeLocal()) return remote();
  const value = process.env.EXCHANGE_LOCAL_URL?.trim();
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  return url.protocol === 'http:' && HERE.has(url.hostname) && !url.username && !url.password ? { origin: url.origin, secret: null } : null;
}

/** Null while mainnet is closed: then nobody is asked. */
export const exchangeUrl = (): string | null => target()?.origin ?? null;

export class ExchangeUnavailable extends Error {}

/** Asks the server. Throws when it is closed, does not answer in time or answers with something else than JSON. */
export async function askExchange(path: string, body?: string, timeout = TIMEOUT_MS): Promise<{ status: number; json: unknown }> {
  const to = target();
  if (!to) throw new ExchangeUnavailable('closed');
  try {
    // `redirect: error`: the secret goes to this host and to no other.
    const response = await fetch(`${to.origin}/v1/${path}`, {
      method: body === undefined ? 'GET' : 'POST', body, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(timeout),
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(to.secret ? { authorization: `Bearer ${to.secret}` } : {}) },
    });
    if (response.status === 401) throw new ExchangeUnavailable('unauthorized');
    return { status: response.status, json: await response.json() };
  } catch (error) {
    if (error instanceof ExchangeUnavailable) throw error;
    // Never the message: it can name the address.
    throw new ExchangeUnavailable(error instanceof Error ? error.name : 'unknown');
  }
}

// ------------------------------------------------------------------------------------------------- keeping it awake

/**
 * The exchange server runs on Vercel, which pauses it when no request is open. So after an answer this site asks it to finish what
 * waits: a match, a transaction without an answer, payouts (`POST /v1/work`). It happens in `after`, when the visitor already has
 * the page, and in this server only: no route of ours passes it on. It is best effort. What stays open goes on with the next
 * request of anybody, so a call that fails or is cut off loses nothing.
 */
async function askToFinish(): Promise<void> {
  try {
    const { status } = await askExchange('work', '{}', WORK_SECONDS * 1_000);
    if (status !== 200) throw new ExchangeUnavailable(String(status));
  } catch (error) {
    console.error('Exchange work:', error instanceof ExchangeUnavailable ? error.message : 'unknown');
  }
}

let open: Promise<void> | null = null;
let next: Promise<void> | null = null;
/** One call at a time, and at most one that waits. So everybody who asks gets a call that began after they asked. */
function finish(): Promise<void> {
  if (!open) return (open = askToFinish().finally(() => { open = null; }));
  return (next ??= open.then(() => { next = null; return finish(); }));
}

/** After an accepted order, a cancel, a new market, and when the console opens. The visitor never waits for it. */
export function finishWork(): void {
  if (!exchangeUrl()) return;
  // Outside of a request there is no "after", for example in a script. Then nothing is asked.
  try { after(finish); } catch { /* best effort */ }
}

const PAYOUT_AGAIN_MS = 60_000;
const askedFor = new Map<string, number>();
/** When a page sees a final market that still holds USDC. Once a minute for each market, however many people look at it. */
export function finishPayouts(markets: readonly { id: string; status: string; locked: string | bigint }[]): void {
  const now = Date.now();
  if (askedFor.size > 1_000) askedFor.clear();
  const due = markets.filter((m) => m.status === 'final' && String(m.locked) !== '0' && now - (askedFor.get(m.id) ?? -Infinity) >= PAYOUT_AGAIN_MS);
  if (due.length === 0) return;
  for (const { id } of due) askedFor.set(id, now);
  finishWork();
}

// ------------------------------------------------------------------------------------------------- what the pages read

/** Every market of the exchange. Throws when they cannot be read, so a page says so instead of showing an empty list. */
export async function exchangeMarkets(): Promise<ExchangeMarket[]> {
  const { status, json } = await askExchange('markets');
  if (status !== 200) throw new ExchangeUnavailable(String(status));
  const markets = readMarkets(json);
  finishPayouts(markets);
  return markets;
}

/** The numbers of the Analytics page. Throws when they cannot be read. */
export async function exchangeNumbers(): Promise<ExchangeNumbers> {
  const { status, json } = await askExchange('analytics');
  if (status !== 200) throw new ExchangeUnavailable(String(status));
  const numbers = readAnalytics(json);
  finishPayouts(numbers.markets);
  return numbers;
}

/**
 * For the owner's console: the list of markets as the server sent it, checked, and what the server says about itself. Each is
 * null when it cannot be read, because the console works without the server too.
 */
export async function exchangeForConsole(): Promise<{ markets: unknown; health: ExchangeHealth | null }> {
  const ask = async <T>(path: string, read: (json: unknown) => T): Promise<T | null> => {
    try {
      const { status, json } = await askExchange(path);
      if (status !== 200) throw new ExchangeUnavailable(String(status));
      return read(json);
    } catch (error) {
      console.error(`Exchange ${path} for the console:`, error instanceof ExchangeUnavailable ? error.message : 'not readable');
      return null;
    }
  };
  const [markets, health] = await Promise.all([ask('markets', (json) => { readMarkets(json); return json; }), ask('health', readHealth)]);
  finishWork();
  return { markets, health };
}

/** Who did what, for the console. Throws when it cannot be read. */
export async function exchangeActivity(): Promise<Activity> {
  const { status, json } = await askExchange('desk/activity');
  if (status !== 200) throw new ExchangeUnavailable(String(status));
  return readActivity(json);
}

/** What visitors wrote on the Support page, for the console. Throws when it cannot be read, also before its table is made. */
export async function supportMessages(): Promise<SupportMessage[]> {
  const { status, json } = await askExchange('support');
  if (status !== 200) throw new ExchangeUnavailable(String(status));
  return readMessages(json);
}

/** One market, or null when the exchange does not have it. */
export async function exchangeMarket(id: string): Promise<ExchangeMarket | null> {
  if (!/^0x[0-9a-f]{64}$/.test(id)) return null;
  const { status, json } = await askExchange(`markets/${id}`);
  if (status === 404) return null;
  if (status !== 200) throw new ExchangeUnavailable(String(status));
  const market = readMarket(json);
  finishPayouts([market]);
  return market.id === id ? market : null;
}
