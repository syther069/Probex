'use client';

import { Web3ProviderClient } from './Web3ProviderClient';

/**
 * Wallet and query providers around the whole app. Rendered on the server too, so every page ships real HTML and
 * notFound() or redirect() can still set the HTTP status. (A client-only wrapper here made every page stream first.)
 */
export function Web3Provider({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return <Web3ProviderClient>{children}</Web3ProviderClient>;
}
