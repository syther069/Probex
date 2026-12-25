'use client';

import { QueryClientProvider } from '@tanstack/react-query';
import { WagmiProvider, type State } from 'wagmi';
import { queryClient, wagmiConfig } from '@/lib/wallet-config';
import { AccountProvider } from '@/lib/account/AccountProvider';
import { ACCOUNTS_ENABLED } from '@/lib/account/config';
import ProfileSignIn from '@/components/profile/ProfileSignIn';

export function Web3ProviderClient({
  children,
  initialState,
}: Readonly<{
  children: React.ReactNode;
  initialState?: State;
}>) {
  return (
    <WagmiProvider config={wagmiConfig} initialState={initialState}>
      <QueryClientProvider client={queryClient}>
        {ACCOUNTS_ENABLED ? <AccountProvider>{children}</AccountProvider> : <>{children}<ProfileSignIn /></>}
      </QueryClientProvider>
    </WagmiProvider>
  );
}
