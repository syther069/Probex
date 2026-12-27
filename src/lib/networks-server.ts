/**
 * Server-side env lookup per network (mainnet plan 5.1). Use only in server code: it reads names by variable, which
 * Next.js never inlines into the browser bundle.
 *
 * `networkEnv('DATABASE_URL', 'mainnet')` reads `DATABASE_URL_MAINNET` and nothing else.
 * `networkEnv('DATABASE_URL', 'testnet')` reads `DATABASE_URL_TESTNET`, then `DATABASE_URL` only while testnet is the
 * build's active network (`NEXT_PUBLIC_ARC_NETWORK`). Blank values count as unset.
 */
import { resolveArcNetworkId } from './arc-network';
import { getNetwork, type NetworkId } from './networks';

function present(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function networkEnv(base: string, network: NetworkId): string | undefined {
  const suffixed = present(process.env[`${base}_${network.toUpperCase()}`]);
  if (suffixed || network === 'mainnet') return suffixed;
  const active = resolveArcNetworkId(process.env.NEXT_PUBLIC_ARC_NETWORK || 'mainnet');
  return active === 'testnet' ? present(process.env[base]) : undefined;
}

/** The RPC server code uses for a network: a private one (`ARC_RPC_URL_<NETWORK>`) when set, else the public one. */
export function serverRpcUrl(network: NetworkId): string {
  // A local copy never asks the real chain.
  if (getNetwork(network).local) return getNetwork(network).rpcUrl;
  return networkEnv('ARC_RPC_URL', network) ?? getNetwork(network).rpcUrl;
}
