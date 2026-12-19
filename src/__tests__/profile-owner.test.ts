import { describe, expect, it } from 'vitest';
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, type Address } from 'viem';
import { ARCSIGNAL_ABI, ARCSIGNAL_ADDRESS } from '@/lib/contracts';
import { hasProfileEvent, profileOwner, setProfileCalls } from '@/lib/profile-owner';

const ACCOUNT = '0x4f36f39175ddd633a528c0ad7614b390a796f634' as Address;
const WALLET = '0xb5fd2471b99e9c7324309a43282a391e87585c5e' as Address;

describe('profileOwner', () => {
  it('uses the signed-in Probex account when accounts are on', () => {
    expect(profileOwner({ accountsEnabled: true, accountAddress: ACCOUNT, walletAddress: WALLET })).toEqual({ address: ACCOUNT, via: 'account' });
  });

  it('falls back to the connected wallet when no account is signed in', () => {
    expect(profileOwner({ accountsEnabled: true, accountAddress: null, walletAddress: WALLET })).toEqual({ address: WALLET, via: 'wallet' });
  });

  it('ignores the account when accounts are off', () => {
    expect(profileOwner({ accountsEnabled: false, accountAddress: ACCOUNT, walletAddress: WALLET })).toEqual({ address: WALLET, via: 'wallet' });
  });

  it('has no owner when nothing is connected', () => {
    expect(profileOwner({ accountsEnabled: true, accountAddress: null, walletAddress: undefined })).toBeNull();
  });
});

describe('setProfileCalls', () => {
  it('is one setProfile call to the Probex contract', () => {
    const calls = setProfileCalls({ username: 'sythe', bio: 'hi', avatarUrl: 'https://x/a.png' });
    expect(calls).toHaveLength(1);
    expect(calls[0].to).toBe(ARCSIGNAL_ADDRESS);
    const decoded = decodeFunctionData({ abi: ARCSIGNAL_ABI, data: calls[0].data });
    expect(decoded.functionName).toBe('setProfile');
    expect(decoded.args).toEqual(['sythe', 'hi', 'https://x/a.png']);
  });
});

describe('hasProfileEvent', () => {
  const values = { username: 'sythe', bio: 'hi', avatarUrl: '' };
  const log = (user: Address, v = values, address: Address = ARCSIGNAL_ADDRESS) => ({
    address,
    topics: encodeEventTopics({ abi: ARCSIGNAL_ABI, eventName: 'ProfileUpdated', args: { user } }) as [`0x${string}`, ...`0x${string}`[]],
    data: encodeAbiParameters([{ type: 'string' }, { type: 'string' }, { type: 'string' }], [v.username, v.bio, v.avatarUrl]),
  });

  it('accepts the matching event from the owner', () => {
    expect(hasProfileEvent([log(ACCOUNT)], ACCOUNT, values)).toBe(true);
  });

  it('rejects an event for another address, other values or another contract', () => {
    expect(hasProfileEvent([log(WALLET)], ACCOUNT, values)).toBe(false);
    expect(hasProfileEvent([log(ACCOUNT, { ...values, bio: 'changed' })], ACCOUNT, values)).toBe(false);
    expect(hasProfileEvent([log(ACCOUNT, values, WALLET)], ACCOUNT, values)).toBe(false);
  });
});
