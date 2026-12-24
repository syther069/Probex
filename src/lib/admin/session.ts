import { createHash, randomBytes } from 'node:crypto';
import type { AdminSession, AdminStore } from './store';

/**
 * Admin console sessions (mainnet plan 6.7). The cookie holds a random token; the database keeps only its SHA-256.
 * A session ends after 30 minutes without use and after 8 hours at most, checked on the server on every request.
 */
export const ADMIN_COOKIE = '__Host-probex-admin';
export const SESSION_IDLE_MS = 30 * 60_000;
export const SESSION_MAX_MS = 8 * 60 * 60_000;

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function createSession(store: AdminStore, passkeyId: string, now: Date): Promise<{ token: string; session: AdminSession }> {
  const token = randomBytes(32).toString('base64url');
  const session: AdminSession = {
    tokenHash: hashToken(token),
    passkeyId,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + SESSION_MAX_MS),
  };
  await store.createSession(session);
  return { token, session };
}

/** The live session for a cookie value, or null when missing, unknown, idle too long or past 8 hours. */
export async function readSession(store: AdminStore, token: string | undefined, now: Date): Promise<AdminSession | null> {
  if (!token || token.length > 128) return null;
  return store.touchSession(hashToken(token), now, SESSION_IDLE_MS);
}

/** Cookie attributes: `__Host-` requires Secure, path "/" and no domain. */
export function sessionCookie(token: string) {
  return {
    name: ADMIN_COOKIE,
    value: token,
    httpOnly: true,
    secure: true,
    sameSite: 'strict' as const,
    path: '/',
    maxAge: SESSION_MAX_MS / 1000,
  };
}

export function clearedSessionCookie() {
  return { ...sessionCookie(''), maxAge: 0 };
}
