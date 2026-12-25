import type { Hash } from 'viem';
import { networkPath } from './network-selection';
import type { NetworkId } from './networks';

/**
 * Confirmed trades this browser made and the server has not saved yet. The hash is kept from the moment the wallet sends the
 * transaction, so a closed tab or a failed request loses nothing: the Portfolio names it to the server (`tx=`), which reads
 * it from Arc, and it is offered for saving again on the next visit.
 */
const KEY = 'probex:unsaved-trades';
/** Arc's public RPC forgets receipts after a few days. By then the index has read the trade. */
const KEEP_MS = 2 * 86_400_000;
const MOST = 20;

type Pending = { hash: Hash; network: NetworkId; at: number };

function read(): Pending[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    if (!Array.isArray(list)) return [];
    return (list as Partial<Pending>[]).filter((p): p is Pending =>
      /^0x[0-9a-f]{64}$/i.test(String(p?.hash)) && typeof p?.at === 'number' && Date.now() - p.at < KEEP_MS && typeof p.network === 'string');
  } catch {
    return [];
  }
}

function write(list: Pending[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(-MOST)));
  } catch {
    // Storage is off or full. The trade is on chain, and the next index run stores it.
  }
}

export const pendingTrades = (network: NetworkId): Hash[] => read().filter((p) => p.network === network).map((p) => p.hash);

export function rememberTrade(network: NetworkId, hash: Hash) {
  write([...read().filter((p) => p.hash !== hash), { hash, network, at: Date.now() }]);
}

export function forgetTrade(hash: Hash) {
  write(read().filter((p) => p.hash !== hash));
}

const sending = new Map<Hash, Promise<boolean>>();

/** Asks the server to save one trade. True when it is stored. A trade that could not be saved stays on the list. */
export function saveTradeNow(network: NetworkId, hash: Hash, send: typeof fetch = fetch): Promise<boolean> {
  const running = sending.get(hash);
  if (running) return running;
  const attempt = (async () => {
    try {
      const response = await send(networkPath('/api/trades', network), {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hash }), signal: AbortSignal.timeout(20_000),
      });
      const body = await response.json() as { saved?: boolean; retry?: boolean };
      if (body.saved === true || body.retry === false) forgetTrade(hash);
      return body.saved === true;
    } catch {
      return false;
    } finally {
      sending.delete(hash);
    }
  })();
  sending.set(hash, attempt);
  return attempt;
}
