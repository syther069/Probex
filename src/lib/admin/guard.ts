import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { NextResponse } from 'next/server';
import { clientIp } from '@/lib/ask-grok';
import { consoleConfig, type ConsoleConfig } from './config';
import { ADMIN_COOKIE, readSession } from './session';
import { sqlAdminStore, type AdminSession, type AdminStore } from './store';
import { ConsoleRefused, type ConsoleContext } from './webauthn';

/**
 * Request-side checks for the admin console. Anything without a valid session gets the same plain 404 as a page that
 * does not exist, so the console looks absent.
 */
export async function requireAdminSession(): Promise<{ session: AdminSession; config: ConsoleConfig; store: AdminStore }> {
  const config = consoleConfig();
  if (!config) notFound();
  const store = sqlAdminStore();
  const jar = await cookies();
  const session = await readSession(store, jar.get(ADMIN_COOKIE)?.value, new Date());
  if (!session) notFound();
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
