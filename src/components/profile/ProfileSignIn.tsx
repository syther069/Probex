'use client';

import { useEffect } from 'react';
import { useConfig } from 'wagmi';
import { onNewWallet } from '@/lib/profile-sign-in';
import { useProfileSignIn } from './useProfileSignIn';

/**
 * Asks once for the free sign-in when the user connects a wallet or switches to another one. Rendered once, next to the wallet
 * provider, and only while Probex accounts are off: an account signs in by itself. Declining changes nothing for browsing
 * and trading.
 */
export default function ProfileSignIn() {
  const config = useConfig();
  const signIn = useProfileSignIn();
  useEffect(() => onNewWallet(config, (address) => void signIn(address, { auto: true })), [config, signIn]);
  return null;
}
