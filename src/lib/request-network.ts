/**
 * The network the current request shows (mainnet plan 5.2), for force-dynamic pages and API routes only: reading
 * headers or cookies makes a page dynamic. Static pages and the app shell read the network in the browser through
 * NetworkProvider instead.
 */
import { cookies, headers } from 'next/headers';
import type { NetworkId } from './networks';
import { buildNetwork, NETWORK_COOKIE, NETWORK_HEADER, networkSwitchOn, selectNetwork } from './network-selection';

export async function getRequestNetwork(): Promise<NetworkId> {
  if (!networkSwitchOn()) return buildNetwork();
  const [h, c] = await Promise.all([headers(), cookies()]);
  return selectNetwork({ param: h.get(NETWORK_HEADER), cookie: c.get(NETWORK_COOKIE)?.value });
}
