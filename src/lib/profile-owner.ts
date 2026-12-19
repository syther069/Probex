import { decodeEventLog, encodeFunctionData, type Address, type Hex } from 'viem';
import type { AccountCall } from '@/lib/account/calls';
import { ARCSIGNAL_ABI, ARCSIGNAL_ADDRESS } from '@/lib/contracts';

export type ProfileValues = { username: string; bio: string; avatarUrl: string };
export type ProfileOwner = { address: Address; via: 'account' | 'wallet' };

/**
 * Whose profile the page edits. With Probex accounts on, the signed-in account is the user's identity (the same rule
 * the portfolio uses), so a passkey user is not asked to connect a separate wallet. Otherwise the connected wallet.
 */
export function profileOwner(i: { accountsEnabled: boolean; accountAddress: Address | null; walletAddress: Address | undefined }): ProfileOwner | null {
  if (i.accountsEnabled && i.accountAddress) return { address: i.accountAddress, via: 'account' };
  if (i.walletAddress) return { address: i.walletAddress, via: 'wallet' };
  return null;
}

/** The one call that saves a profile on the Probex contract, for the account's user operation. */
export function setProfileCalls(v: ProfileValues): AccountCall[] {
  return [{
    to: ARCSIGNAL_ADDRESS,
    data: encodeFunctionData({ abi: ARCSIGNAL_ABI, functionName: 'setProfile', args: [v.username, v.bio, v.avatarUrl] }),
  }];
}

type Log = { address: Address; data: Hex; topics: readonly Hex[] };

/** True when the receipt carries the ProfileUpdated event for this owner with exactly these values. */
export function hasProfileEvent(logs: readonly Log[], owner: Address, v: ProfileValues): boolean {
  return logs.some((log) => {
    if (log.address.toLowerCase() !== ARCSIGNAL_ADDRESS.toLowerCase()) return false;
    try {
      const decoded = decodeEventLog({ abi: ARCSIGNAL_ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
      if (decoded.eventName !== 'ProfileUpdated') return false;
      const args = decoded.args as unknown as { user: string } & ProfileValues;
      return args.user.toLowerCase() === owner.toLowerCase()
        && args.username === v.username && args.bio === v.bio && args.avatarUrl === v.avatarUrl;
    } catch {
      return false;
    }
  });
}
