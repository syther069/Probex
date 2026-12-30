/**
 * How this site's own server reaches the Rust server. The browser never learns the address. While mainnet is closed in the code
 * (networks.ts) the only address there can be is one on this computer, for the development server (exchange/local.ts). Once it is
 * open, EXCHANGE_URL names the server and EXCHANGE_SITE_SECRET proves that our site asks. Server only: never in the browser, a log
 * or an error.
 */
import { getNetwork } from '@/lib/networks';
import { exchangeLocal } from './local';
import { readAnalytics, readHealth, readMarket, readMarkets, type ExchangeHealth, type ExchangeMarket, type ExchangeNumbers } from './types';

const HERE = new Set(['127.0.0.1', 'localhost', '[::1]']);
const TIMEOUT_MS = 12_000;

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
export async function askExchange(path: string, body?: string): Promise<{ status: number; json: unknown }> {
  const to = target();
  if (!to) throw new ExchangeUnavailable('closed');
  try {
    // `redirect: error`: the secret goes to this host and to no other.
    const response = await fetch(`${to.origin}/v1/${path}`, {
      method: body === undefined ? 'GET' : 'POST', body, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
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

/** Every market of the exchange. Throws when they cannot be read, so a page says so instead of showing an empty list. */
export async function exchangeMarkets(): Promise<ExchangeMarket[]> {
  const { status, json } = await askExchange('markets');
  if (status !== 200) throw new ExchangeUnavailable(String(status));
  return readMarkets(json);
}

/** The numbers of the Analytics page. Throws when they cannot be read. */
export async function exchangeNumbers(): Promise<ExchangeNumbers> {
  const { status, json } = await askExchange('analytics');
  if (status !== 200) throw new ExchangeUnavailable(String(status));
  return readAnalytics(json);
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
  return { markets, health };
}

/** One market, or null when the exchange does not have it. */
export async function exchangeMarket(id: string): Promise<ExchangeMarket | null> {
  if (!/^0x[0-9a-f]{64}$/.test(id)) return null;
  const { status, json } = await askExchange(`markets/${id}`);
  if (status === 404) return null;
  if (status !== 200) throw new ExchangeUnavailable(String(status));
  const market = readMarket(json);
  return market.id === id ? market : null;
}
