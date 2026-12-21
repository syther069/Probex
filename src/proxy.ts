import { NextResponse, type NextRequest } from 'next/server';
import { MAINTENANCE_HTML, isMaintenancePath, maintenanceEnabled } from '@/lib/maintenance';
import { NETWORK_COOKIE, NETWORK_HEADER, networkSwitchOn, parseNetwork } from '@/lib/network-selection';

/**
 * 1. Maintenance mode (on by default in production): pages get the notice, with 503 so search engines keep the old
 *    index.
 * 2. `?network=testnet|mainnet` (mainnet plan 5.2): remembered in the `probex-network` cookie and forwarded to server
 *    code as the `x-probex-network` request header, so this request already renders the chosen network. Only while
 *    the network switch is on (networkSwitchOn).
 */
export function proxy(request: NextRequest) {
  if (!maintenanceEnabled() || !isMaintenancePath(request.nextUrl.pathname)) {
    const network = networkSwitchOn() ? parseNetwork(request.nextUrl.searchParams.get('network')) : null;
    if (!network) return NextResponse.next();
    const headers = new Headers(request.headers);
    headers.set(NETWORK_HEADER, network);
    const response = NextResponse.next({ request: { headers } });
    response.cookies.set(NETWORK_COOKIE, network, { path: '/', maxAge: 31_536_000, sameSite: 'lax' });
    return response;
  }
  return new NextResponse(MAINTENANCE_HTML, {
    status: 503,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'retry-after': '86400',
      'x-robots-tag': 'noindex',
    },
  });
}

export const config = {
  matcher: ['/((?!api/|_next/static|_next/image).*)'],
};
