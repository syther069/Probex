import { NextResponse, type NextRequest } from 'next/server';
import { MAINTENANCE_HTML, isMaintenancePath, maintenanceEnabled } from '@/lib/maintenance';

/** Maintenance mode (on unless MAINTENANCE_MODE=false): pages get the notice, with 503 so search engines keep the old index. */
export function proxy(request: NextRequest) {
  if (!maintenanceEnabled() || !isMaintenancePath(request.nextUrl.pathname)) return NextResponse.next();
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
