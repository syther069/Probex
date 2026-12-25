'use client';

import { useEffect, useRef } from 'react';
import { useConnection } from 'wagmi';
import { isNewWallet } from '@/lib/profile-sign-in';
import { useProfileSignIn } from './useProfileSignIn';

/**
 * Asks once for the free sign-in when the user connects a wallet or switches to another one. Rendered once, next to the wallet
 * provider, and only while Probex accounts are off: an account signs in by itself. Declining changes nothing for browsing
 * and trading.
 */
export default function ProfileSignIn() {
  const { address, status } = useConnection();
  const signIn = useProfileSignIn();
  const last = useRef<Parameters<typeof isNewWallet>[0]>(null);
  useEffect(() => {
    const now = { status, address };
    const isNew = isNewWallet(last.current, now);
    last.current = now;
    if (isNew && address) void signIn(address, { auto: true });
  }, [address, status, signIn]);
  return null;
}
