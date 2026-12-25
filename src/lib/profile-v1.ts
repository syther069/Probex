/**
 * Profiles saved on the first Probex contract, before profiles moved to the accounts database. Only read, never written: the
 * owner sees the old name and bio until there is a stored profile, and the old name stays theirs. Server only.
 */
import { zeroAddress, type Address } from 'viem';
import { ARCSIGNAL_ABI, ARCSIGNAL_ADDRESS, publicClient } from './contracts';
import { isAvatarUrl } from './profile-rules';

export type OldProfile = { username: string; bio: string; avatarUrl: string };
const contract = { address: ARCSIGNAL_ADDRESS, abi: ARCSIGNAL_ABI } as const;

export async function readV1Profile(address: Address): Promise<OldProfile | null> {
  if (ARCSIGNAL_ADDRESS === zeroAddress) return null;
  const { username, bio, avatarUrl } = await publicClient.readContract({ ...contract, functionName: 'getProfile', args: [address] });
  return username || bio || avatarUrl ? { username, bio, avatarUrl: isAvatarUrl(avatarUrl) ? avatarUrl : '' } : null;
}

export async function v1NameOwner(username: string): Promise<Address | null> {
  if (ARCSIGNAL_ADDRESS === zeroAddress) return null;
  const owner = await publicClient.readContract({ ...contract, functionName: 'getAddressByUsername', args: [username] });
  return owner === zeroAddress ? null : owner;
}
