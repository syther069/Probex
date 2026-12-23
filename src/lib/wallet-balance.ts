import { createPublicClient, formatUnits, http, type Address, type PublicClient } from 'viem';
import { ARCSIGNAL_ADDRESS, publicClient, USDC_ABI, USDC_ADDRESS } from './contracts';
import { buildNetwork } from './network-selection';
import { getNetwork, type NetworkId } from './networks';
import { serverRpcUrl } from './networks-server';

export function isWalletAddress(value: string): value is Address {
  return /^0x[a-fA-F0-9]{40}$/.test(value);
}

/** The build network keeps its shared client; the other Arc network gets one of its own. */
function clientFor(network: NetworkId): PublicClient {
  if (network === buildNetwork()) return publicClient as PublicClient;
  return createPublicClient({ chain: getNetwork(network).chain, transport: http(serverRpcUrl(network)) });
}

export async function readArcWalletUsdc(address: Address, network: NetworkId = buildNetwork()) {
  const client = clientFor(network);
  const usdc = network === buildNetwork() ? USDC_ADDRESS : getNetwork(network).usdc;
  const [nativeWei, erc20Raw, allowanceRaw] = await Promise.all([
    client.getBalance({ address }),
    client.readContract({
      address: usdc,
      abi: USDC_ABI,
      functionName: 'balanceOf',
      args: [address],
    }),
    client.readContract({
      address: usdc,
      abi: USDC_ABI,
      functionName: 'allowance',
      args: [address, ARCSIGNAL_ADDRESS],
    }),
  ]);

  return {
    nativeWei,
    erc20Raw: erc20Raw as bigint,
    allowanceRaw: allowanceRaw as bigint,
  };
}

export function serializeArcWalletUsdc(value: Awaited<ReturnType<typeof readArcWalletUsdc>>) {
  return {
    nativeWei: value.nativeWei.toString(),
    erc20Raw: value.erc20Raw.toString(),
    allowanceRaw: value.allowanceRaw.toString(),
    usdc: formatUnits(value.erc20Raw, 6),
    nativeUsdc: formatUnits(value.nativeWei, 18),
  };
}
