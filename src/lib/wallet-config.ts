import { QueryClient } from '@tanstack/react-query';
import { createConfig, http } from 'wagmi';
import { arbitrum, base, mainnet, sepolia } from 'wagmi/chains';
import { injected } from 'wagmi/connectors/injected';
import { walletConnect } from 'wagmi/connectors/walletConnect';
import { arcChain } from './contracts';
import { activeArcNetwork } from './arc-network';
import { buildNetwork, networkSwitchOn } from './network-selection';
import { NETWORK_IDS, NETWORKS } from './networks';

export { arcChain };

const rpcUrl = activeArcNetwork.testnet
  ? (process.env.NEXT_PUBLIC_ARC_RPC_URL || process.env.NEXT_PUBLIC_ARC_TESTNET_RPC_URL || arcChain.rpcUrls.default.http[0])
  : (process.env.NEXT_PUBLIC_ARC_RPC_URL || arcChain.rpcUrls.default.http[0]);

export const arcChainConfig = {
  chainId: arcChain.id,
  name: arcChain.name,
  network: activeArcNetwork.network,
  nativeCurrency: arcChain.nativeCurrency,
  rpcUrl,
  blockExplorerUrl: arcChain.blockExplorers.default.url,
  cctpTokenMessenger: activeArcNetwork.cctpTokenMessenger,
  usdcAddress: activeArcNetwork.usdc,
  decimals: 6,
};

const walletConnectProjectId = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID;

function getConnectors() {
  try {
    // WalletConnect adds QR sign-in from any mobile wallet; only when a project id is set.
    return walletConnectProjectId
      ? [injected(), walletConnect({
        projectId: walletConnectProjectId,
        showQrModal: true,
        metadata: {
          name: 'Probex',
          description: 'AI-assisted USDC prediction markets on Arc',
          url: typeof window !== 'undefined' ? window.location.origin : '',
          icons: [],
        },
      })]
      : [injected()];
  } catch {
    return [];
  }
}

/** The other Arc network, only where the visitor can choose it (the network switch). */
const otherArc = NETWORK_IDS.filter((id) => networkSwitchOn() && id !== buildNetwork()).map((id) => NETWORKS[id].chain);

export const wagmiConfig = createConfig({
  chains: [arcChain, ...otherArc, mainnet, base, arbitrum, sepolia],
  ssr: true,
  connectors: getConnectors(),
  multiInjectedProviderDiscovery: true,
  // Arc's public RPC rate-limits Multicall3 aggregate3 (`Request exceeds defined
  // limit`). Wagmi then leaves useReadContract data undefined and the UI showed 0 USDC.
  batch: { multicall: false },
  transports: {
    [arcChain.id]: http(arcChainConfig.rpcUrl, {
      retryCount: 2,
      retryDelay: 400,
    }),
    ...Object.fromEntries(otherArc.map((chain) => [chain.id, http(chain.rpcUrls.default.http[0], { retryCount: 2, retryDelay: 400 })])),
    [mainnet.id]: http(),
    [base.id]: http(),
    [arbitrum.id]: http(),
    [sepolia.id]: http(),
  },
});

const browserQueryClient = new QueryClient();
/**
 * The query cache of a page. In the browser there is one. On the server each page gets its own: the process renders pages for
 * everybody, and a shared cache would show the numbers of the first page it ever rendered.
 */
export const pageQueryClient = (): QueryClient => (typeof window === 'undefined' ? new QueryClient() : browserQueryClient);
