type Networks = typeof import('@/lib/networks');

/**
 * Mainnet closed again, as one changed line in networks.ts would do it: for `vi.doMock('@/lib/networks', closed)` and a fresh
 * import after it. The code of the closed state stays, so it stays tested.
 */
export async function closed(original: () => Promise<unknown>): Promise<Networks> {
  const real = await original() as Networks;
  const shut = (config: import('@/lib/networks').NetworkConfig) => (config.id === 'mainnet' ? { ...config, status: 'prelaunch' as const, exchange: config.local ? config.exchange : null } : config);
  const NETWORKS = { testnet: real.NETWORKS.testnet, mainnet: shut(real.NETWORKS.mainnet) };
  return { ...real, MAINNET_EXCHANGE: null, NETWORKS, getNetwork: (id) => NETWORKS[id] };
}
