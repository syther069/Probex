/**
 * The public address of the site, read in one place from SITE_URL.
 * Used for metadataBase, canonical and OG URLs, the sitemap and robots.txt.
 *
 * Unset in development: http://localhost:3000.
 * Unset in production: the live domain. It was arc-signal.xyz until 26 December 2026; that address forwards here.
 * Contract data already on chain links to the old domain and is not affected by this setting.
 */
const DEV_FALLBACK = 'http://localhost:3000';
const PRODUCTION_FALLBACK = 'https://theprobex.xyz';

type Env = Record<string, string | undefined>;

export function resolveSiteUrl(env: Env = process.env): string {
  const raw = env.SITE_URL?.trim();
  if (raw) {
    try {
      const url = new URL(raw);
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
      }
    } catch {
      // Not a URL: fall through to the default.
    }
  }
  return env.NODE_ENV === 'production' ? PRODUCTION_FALLBACK : DEV_FALLBACK;
}

/** Full URL for a site path, for example absoluteUrl('/docs'). */
export function absoluteUrl(pathname: string, env: Env = process.env): string {
  return `${resolveSiteUrl(env)}/${pathname.replace(/^\/+/, '')}`;
}

export const SITE_URL = resolveSiteUrl();
