import { resolveSiteUrl } from '@/lib/site-url';

/**
 * Admin console settings (mainnet plan 6.7, PR 7). The console is off unless all of these are set:
 * - ADMIN_CONSOLE_PATH: the unlinked path, 16 to 64 characters of a-z, 0-9 and "-". Hiding, not the lock.
 * - ADMIN_RP_ID: the WebAuthn relying party id, the domain the passkeys are bound to (for example arc-signal.xyz).
 *   It must be the site's host or a parent domain of it. Passkeys stop working if this changes, so set it to the
 *   long-term domain before registering.
 * - DATABASE_URL_ACCOUNTS: the shared database that keeps the passkeys, sessions and sign-in log.
 * The expected origin comes from SITE_URL (src/lib/site-url.ts), never from the request's Host header.
 */
export type ConsoleConfig = {
  slug: string;
  rpID: string;
  rpName: string;
  origin: string;
};

type Env = Record<string, string | undefined>;

/** Where the console pages live in the app folder. Direct requests to it are hidden by the proxy. */
export const CONSOLE_INTERNAL_PREFIX = '/probex-console-internal';

const SLUG = /^[a-z0-9-]{16,64}$/;
const HOST = /^[a-z0-9.-]+$/;

export function consoleConfig(env: Env = process.env): ConsoleConfig | null {
  const slug = env.ADMIN_CONSOLE_PATH?.trim() ?? '';
  if (!SLUG.test(slug)) return null;
  const rpID = env.ADMIN_RP_ID?.trim().toLowerCase() ?? '';
  if (!HOST.test(rpID)) return null;
  if (!env.DATABASE_URL_ACCOUNTS?.trim()) return null;
  const site = new URL(resolveSiteUrl(env));
  const host = site.hostname.toLowerCase();
  if (host !== rpID && !host.endsWith(`.${rpID}`)) return null;
  return { slug, rpID, rpName: 'Probex console', origin: site.origin };
}

/** Pure routing rule for the proxy: rewrite the console path, hide the internal folder, leave the rest. */
export function consoleRoute(
  pathname: string,
  slug: string | null,
): { kind: 'rewrite'; path: string } | { kind: 'hide' } | null {
  if (pathname === CONSOLE_INTERNAL_PREFIX || pathname.startsWith(`${CONSOLE_INTERNAL_PREFIX}/`)) return { kind: 'hide' };
  if (!slug) return null;
  const base = `/${slug}`;
  if (pathname === base) return { kind: 'rewrite', path: CONSOLE_INTERNAL_PREFIX };
  if (pathname.startsWith(`${base}/`)) return { kind: 'rewrite', path: `${CONSOLE_INTERNAL_PREFIX}${pathname.slice(base.length)}` };
  return null;
}
