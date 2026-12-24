/**
 * The one place server code gets a signing account (mainnet plan PR 6, RF4). Server only: it reads private keys.
 *
 * Keys are per network through networkEnv: `RESOLVER_PRIVATE_KEY_MAINNET` for mainnet; for testnet
 * `RESOLVER_PRIVATE_KEY_TESTNET`, or today's `RESOLVER_PRIVATE_KEY` while testnet is the build network.
 *
 * It refuses, without ever printing a key, when the key is unset or malformed, belongs to a compromised wallet, is the
 * same on both networks, or when the RPC client the caller will sign through is on another chain.
 */
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { getNetwork, type NetworkId } from './networks';
import { networkEnv } from './networks-server';
import { isCompromisedWallet } from './status-labels';

export type SignerRole = 'resolver' | 'proposer' | 'anchor' | 'guardian' | 'creator';

/** Env names tried in order. Proposals fall back to the resolver key, as settle-v2 does today. */
const KEY_ENV: Record<SignerRole, readonly string[]> = {
  resolver: ['RESOLVER_PRIVATE_KEY'],
  proposer: ['SETTLEMENT_PROPOSER_PRIVATE_KEY', 'RESOLVER_PRIVATE_KEY'],
  anchor: ['ANCHOR_PRIVATE_KEY'],
  // Pauses trading from the owner console. No fallback: only the pause guardian holds PAUSER_ROLE.
  guardian: ['PAUSE_GUARDIAN_PRIVATE_KEY'],
  // Creates mainnet markets and holds only the seed float (M3). No fallback, and it may not be another role's key.
  creator: ['MARKET_CREATOR_PRIVATE_KEY'],
};

const PRIVATE_KEY = /^0x[0-9a-fA-F]{64}$/;

export class SignerRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SignerRefused';
  }
}

function keyFor(network: NetworkId, role: SignerRole): { name: string; value: string | undefined } {
  for (const base of KEY_ENV[role]) {
    const value = networkEnv(base, network);
    if (value) return { name: base, value };
  }
  return { name: `${KEY_ENV[role][0]}_${network.toUpperCase()}`, value: undefined };
}

export async function getSigner(
  network: NetworkId,
  role: SignerRole,
  client: { getChainId(): Promise<number> },
): Promise<PrivateKeyAccount> {
  const { name, value } = keyFor(network, role);
  if (!value) throw new SignerRefused(`${name} is not set`);
  if (!PRIVATE_KEY.test(value)) throw new SignerRefused(`${name} is not a valid private key`);

  const other = keyFor(network === 'mainnet' ? 'testnet' : 'mainnet', role).value;
  if (other && other.toLowerCase() === value.toLowerCase()) {
    throw new SignerRefused(`${role} uses the same key on both networks; give each network its own key`);
  }

  if (role === 'creator') {
    const shared = (Object.keys(KEY_ENV) as SignerRole[]).find((r) => r !== 'creator' && networkEnv(KEY_ENV[r][0], network)?.toLowerCase() === value.toLowerCase());
    if (shared) throw new SignerRefused(`creator uses the same key as ${shared}; give market creation its own key`);
  }

  const account = privateKeyToAccount(value as `0x${string}`);
  if (isCompromisedWallet(account.address)) {
    throw new SignerRefused(`${role} key belongs to a compromised wallet (${account.address}); never use it`);
  }

  const expected = getNetwork(network).chainId;
  const actual = await client.getChainId().catch(() => null);
  if (actual === null) throw new SignerRefused(`could not read the RPC chain id for ${network}`);
  if (actual !== expected) throw new SignerRefused(`RPC chain ${actual} is not ${network} (${expected})`);

  return account;
}
