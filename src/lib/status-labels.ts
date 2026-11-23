/**
 * Pure label helpers for the public /status page. Kept free of chain or database calls so
 * they can be unit tested.
 */

/** Wallets known to be compromised (HANDOFF.md, security incident 2026-11-20). Lowercase. */
export const COMPROMISED_WALLETS: readonly string[] = [
  '0x93c55fdc841835fb61b944c6970f334ad4a2a5d6',
  '0xa53ad24909d9e5f4ee015b90eaa0fba5c0b9a9a5',
];

export function isCompromisedWallet(address: string | null | undefined): boolean {
  return typeof address === 'string' && COMPROMISED_WALLETS.includes(address.toLowerCase());
}

/** One fixed number format so the page reads the same for every visitor (no 3,27,61,759). */
export function formatCount(value: bigint | number): string {
  return new Intl.NumberFormat('en-US').format(value);
}

export function networkLabel(network: { testnet: boolean; chainId: number }): string {
  return `Arc ${network.testnet ? 'testnet' : 'mainnet'} (chain ${network.chainId})`;
}

/**
 * Describes how far the market index trails the chain head.
 * A negative lag means the index was built on a different chain or deployment
 * (for example testnet block heights compared with mainnet), so no lag number is shown.
 */
export function indexLagLabel(head: bigint | null, lastIndexedBlock: bigint | null): string {
  if (head === null || lastIndexedBlock === null) return 'Unavailable';
  const lag = head - lastIndexedBlock;
  if (lag < 0n) return 'Index belongs to another network';
  return `${formatCount(lag)} blocks behind`;
}

export function ownerLabel(owner: string | null, paused: boolean | null): string {
  if (!owner) return 'Unavailable';
  if (isCompromisedWallet(owner)) return `${owner} (compromised key; contract ${paused ? 'paused' : 'NOT paused'}; do not use)`;
  return owner;
}
