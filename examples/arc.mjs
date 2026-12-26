/** Shared by the examples: Arc Testnet and the live Probex contracts. Reading needs no key and no account. */
import { readFileSync } from 'node:fs';
import { createPublicClient, defineChain, http, parseAbi } from 'viem';

const deployment = JSON.parse(readFileSync(new URL('../deployments/arc-5042002-v2_1.json', import.meta.url), 'utf8'));
export const { factory, router } = deployment.contracts;

const RPC = process.env.ARC_RPC_URL || 'https://rpc.testnet.arc.io';
export const client = createPublicClient({
  chain: defineChain({ id: 5042002, name: 'Arc Testnet', nativeCurrency: { name: 'USDC', symbol: 'USDC', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } }),
  transport: http(RPC, { retryCount: 5 }),
});

export const factoryAbi = parseAbi(['function allMarkets() view returns (address[])']);
export const marketAbi = parseAbi([
  'function ancillaryData() view returns (bytes)', 'function closeTime() view returns (uint64)', 'function tradingOpen() view returns (bool)',
  'function marketState() view returns (uint8)', 'function outcome() view returns (uint8)', 'function amm() view returns (address)',
]);
export const ammAbi = parseAbi(['function reserves() view returns (uint256 yes, uint256 no)']);
export const routerAbi = parseAbi(['function quoteBuy(address market, bool buyYes, uint256 usdcIn) view returns (uint256 pairs, uint256 tokensOut)']);
