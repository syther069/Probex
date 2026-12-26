/**
 * Which network a request or page shows (mainnet plan 5.2). Order: `?network=` in the URL, then the
 * `probex-network` cookie, then the default. Safe for both server and browser code.
 */
import { resolveArcNetworkId } from './arc-network';
import { isNetworkId, NETWORKS, type NetworkId } from './networks';

/**
 * The switch between networks (header pill, `?network=`, prelaunch panel) ships off. It turns on only with
 * NEXT_PUBLIC_NETWORK_SWITCH=true on a testnet build: wallet, contracts and data still come from the build network
 * until PR 5, so a mainnet build must never show the testnet label or banner. Off, everything shows the build network.
 * Literal env reads, so the browser bundle inlines them.
 */
export function networkSwitchOn(): boolean {
  return process.env.NEXT_PUBLIC_NETWORK_SWITCH?.trim() === 'true' && buildNetwork() === 'testnet';
}

/** The network this build's wallet config, contracts and data use (NEXT_PUBLIC_ARC_NETWORK). */
export function buildNetwork(): NetworkId {
  return resolveArcNetworkId(process.env.NEXT_PUBLIC_ARC_NETWORK || 'mainnet');
}

export const NETWORK_COOKIE = 'probex-network';
/** Set by src/proxy.ts on the forwarded request when the URL carries a valid `?network=`. */
export const NETWORK_HEADER = 'x-probex-network';
const ONE_YEAR_SECONDS = 31_536_000;

export function parseNetwork(value: string | null | undefined): NetworkId | null {
  const v = value?.trim().toLowerCase();
  return isNetworkId(v) ? v : null;
}

/** Testnet while mainnet is in prelaunch. */
export function defaultNetwork(): NetworkId {
  return NETWORKS.mainnet.status === 'live' ? 'mainnet' : 'testnet';
}

export function selectNetwork(input: { param?: string | null; cookie?: string | null }): NetworkId {
  return parseNetwork(input.param) ?? parseNetwork(input.cookie) ?? defaultNetwork();
}

/** The same link with `network=<id>` set. Relative links stay relative. */
export function withNetwork(href: string, id: NetworkId): string {
  const absolute = /^[a-z][a-z0-9+.-]*:/i.test(href);
  const url = new URL(href, 'http://relative.invalid');
  url.searchParams.set('network', id);
  return absolute ? url.toString() : `${url.pathname}${url.search}${url.hash}`;
}

/**
 * The network an API call asks for. Only `?network=` counts, never the cookie: these responses are cached by URL, so a
 * cookie would serve one network's markets to a visitor of the other.
 */
export function apiNetwork(url: string): NetworkId {
  const asked = networkSwitchOn() ? parseNetwork(new URL(url).searchParams.get('network')) : null;
  return asked ?? buildNetwork();
}

/** A page or API path for a network. Unchanged for the build network. */
export function networkPath(path: string, id: NetworkId): string {
  return id === buildNetwork() ? path : withNetwork(path, id);
}

export function networkCookie(id: NetworkId): string {
  return `${NETWORK_COOKIE}=${id}; Path=/; Max-Age=${ONE_YEAR_SECONDS}; SameSite=Lax`;
}

const GATED_PREFIXES = ['/markets', '/market', '/portfolio', '/leaderboard', '/ai-leaderboard', '/feed', '/analytics',
  '/world-cup', '/transaction', '/profile'];

/** App pages that show the prelaunch panel instead of their content while mainnet is in prelaunch. */
export function isPrelaunchGatedPath(pathname: string): boolean {
  return GATED_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** Pages that follow the chosen network once mainnet is live. The other gated pages still show the build network. */
const NETWORK_AWARE_PREFIXES = ['/markets', '/market', '/portfolio'];

/** A page that would show testnet data in mainnet mode: gated, and not built for both networks yet. */
export function isTestnetOnlyPath(pathname: string): boolean {
  return isPrelaunchGatedPath(pathname) && !NETWORK_AWARE_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** The network named by a `document.cookie` string, or the default. */
export function readNetworkCookie(cookieString: string): NetworkId {
  const match = cookieString.match(new RegExp(`(?:^|;\\s*)${NETWORK_COOKIE}=([^;]*)`));
  return parseNetwork(match?.[1]) ?? defaultNetwork();
}

/**
 * Runs in <head> before paint: sets `<html data-network>` from the cookie, so the mainnet colours and the hiding of
 * network-gated content apply on the first frame. Kept dependency-free; mirrors readNetworkCookie.
 */
export const NETWORK_INIT_SCRIPT = `try {
  var m = document.cookie.match(/(?:^|;\\s*)${NETWORK_COOKIE}=([^;]*)/);
  var v = m ? m[1].trim().toLowerCase() : '';
  document.documentElement.setAttribute('data-network', v === 'mainnet' || v === 'testnet' ? v : '${defaultNetwork()}');
} catch (e) {
  document.documentElement.setAttribute('data-network', '${defaultNetwork()}');
}`;
