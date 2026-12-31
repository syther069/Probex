'use client';

import { useState } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { WagmiProvider, type State } from 'wagmi';
import { pageQueryClient, wagmiConfig } from '@/lib/wallet-config';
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
  const [queryClient] = useState(pageQueryClient);
  return (
    <WagmiProvider config={wagmiConfig} initialState={initialState}>
      <QueryClientProvider client={queryClient}>
        {ACCOUNTS_ENABLED ? <AccountProvider>{children}</AccountProvider> : <>{children}<ProfileSignIn /></>}
      </QueryClientProvider>
    </WagmiProvider>
  );
}
