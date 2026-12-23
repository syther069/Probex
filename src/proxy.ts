import { NextResponse, type NextRequest } from 'next/server';
import { consoleConfig, consoleRoute } from '@/lib/admin/config';
import { MAINTENANCE_HTML, isMaintenancePath, maintenanceEnabled } from '@/lib/maintenance';
import { NETWORK_COOKIE, NETWORK_HEADER, networkSwitchOn, parseNetwork } from '@/lib/network-selection';

/**
 * 1. Maintenance mode (on by default in production): pages get the notice, with 503 so search engines keep the old
 *    index.
 * 2. `?network=testnet|mainnet` (mainnet plan 5.2): remembered in the `probex-network` cookie and forwarded to server
 *    code as the `x-probex-network` request header, so this request already renders the chosen network. Only while
 *    the network switch is on (networkSwitchOn).
 * 0. Admin console (mainnet plan 6.7): `/<ADMIN_CONSOLE_PATH>/...` is served from the internal console folder, also
 *    during maintenance, with noindex and no-store. Direct requests to the internal folder get the normal 404. The
 *    console pages and handlers check the session themselves; the path only hides them.
 */
export function proxy(request: NextRequest) {
  const route = consoleRoute(request.nextUrl.pathname, consoleConfig()?.slug ?? null);
  if (route?.kind === 'rewrite') {
    const url = new URL(route.path, request.url);
    url.search = request.nextUrl.search;
    const response = NextResponse.rewrite(url);
    response.headers.set('x-robots-tag', 'noindex, nofollow');
    response.headers.set('cache-control', 'no-store');
    return response;
  }
  if (!maintenanceEnabled() || !isMaintenancePath(request.nextUrl.pathname)) {
    if (route?.kind === 'hide') return NextResponse.rewrite(new URL(HIDDEN_PATH, request.url));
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

/** A path with no route, so hidden requests get exactly the site's normal 404 page. */
const HIDDEN_PATH = '/probex-hidden-route';

export const config = {
  matcher: ['/((?!api/|_next/static|_next/image).*)'],
};
