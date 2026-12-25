'use client';

import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Address } from 'viem';
import { useSignMessage } from 'wagmi';
import toast from 'react-hot-toast';
import { signInToProfile, type SignInResult } from '@/lib/profile-sign-in';

const TOAST_ID = 'profile-sign-in';

/** Signs a connected wallet in with one free signature, says what is happening, and shows the profile as signed in. */
export function useProfileSignIn() {
  const client = useQueryClient();
  const { signMessageAsync } = useSignMessage();
  return useCallback(async (address: Address, options?: { auto: boolean }): Promise<SignInResult> => {
    const result = await signInToProfile(address, (message) => {
      toast.loading('One free signature to sign in. It is not a transaction and costs no gas.', { id: TOAST_ID });
      return signMessageAsync({ account: address, message });
    }, options);
    toast.dismiss(TOAST_ID);
    if (result === 'ok') await client.invalidateQueries({ queryKey: ['own-profile', address.toLowerCase()] });
    return result;
  }, [client, signMessageAsync]);
}
