import { cookies } from 'next/headers';
import { clientIp } from '@/lib/rate-limit';
import { notFound, redirect } from 'next/navigation';
import { NextResponse } from 'next/server';
import { consoleConfig, type ConsoleConfig } from './config';
import { signInPath } from './return-path';
import { ADMIN_COOKIE, readSession } from './session';
import { sqlAdminStore, type AdminSession, type AdminStore } from './store';
import { ConsoleRefused, type ConsoleContext } from './webauthn';

/**
 * Request-side checks for the admin console. A page without a valid session leads to the sign-in page of the same private
 * path, which answers there anyway, so this tells a visitor nothing new. Every console step (actions, auth) without a
 * session, and everything while the console is off, gets the same plain 404 as a page that does not exist.
 *
 * `page` is the page's own path below the private path, and `searchParams` its filters: the owner comes back to both.
 */
export async function requireAdminSession(
  page: string, searchParams: Promise<Record<string, string | string[] | undefined>>,
): Promise<{ session: AdminSession; config: ConsoleConfig; store: AdminStore }> {
  const config = consoleConfig();
  if (!config) notFound();
  const store = sqlAdminStore();
  const jar = await cookies();
  const token = jar.get(ADMIN_COOKIE)?.value;
  const session = await readSession(store, token, new Date());
  if (!session) redirect(signInPath(config.slug, page, await searchParams, Boolean(token)));
  return { session, config, store };
}

export function notFoundResponse(): NextResponse {
  return new NextResponse('Not found', { status: 404, headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' } });
}

/** Context for a console POST, or null (send a 404) when the console is off or the request is cross-site. */
export function consoleRequestContext(request: Request): ConsoleContext | null {
  const config = consoleConfig();
  if (!config) return null;
  if (request.method !== 'POST' || request.headers.get('origin') !== config.origin) return null;
  return { store: sqlAdminStore(), config, ip: clientIp(request), now: new Date() };
}

export function refusalResponse(error: unknown): NextResponse {
  if (error instanceof ConsoleRefused) {
    if (error.status === 404) return notFoundResponse();
    return NextResponse.json({ error: error.message }, { status: error.status, headers: { 'cache-control': 'no-store' } });
  }
  throw error;
}
