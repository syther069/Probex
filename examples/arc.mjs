/** Shared by the examples: Arc mainnet and the live Probex exchange. Reading needs no key and no account. */
import { readFileSync } from 'node:fs';
import { createPublicClient, defineChain, formatUnits, http, parseAbi } from 'viem';

export const record = JSON.parse(readFileSync(new URL('../deployments/arc-5042-exchange-opening.json', import.meta.url), 'utf8'));

const RPC = process.env.ARC_RPC_URL || 'https://rpc.mainnet.arc.io';
const client = createPublicClient({
  chain: defineChain({ id: 5042, name: 'Arc', nativeCurrency: { name: 'USDC', symbol: 'USDC', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } }),
  transport: http(RPC, { retryCount: 5 }),
});

const abi = parseAbi([
  'function paused() view returns (bool)', 'function limits() view returns (uint128 order, uint128 market, uint128 total)',
  'function hardOrderLimit() view returns (uint128)', 'function hardMarketLimit() view returns (uint128)', 'function hardTotalLimit() view returns (uint128)',
  'function totalLocked() view returns (uint256)', 'function owed() view returns (uint256)', 'function marketPaused(bytes32 marketId) view returns (bool)',
  'struct MarketState { uint40 closeTime; uint40 cancelTime; uint32 disputeWindow; uint40 proposedAt; uint40 bondHeldAt; uint8 status; uint8 outcome; uint128 locked; uint128 bond; address disputer; }',
  'function market(bytes32 marketId) view returns (MarketState)',
]);

/** Calls a reading function of the exchange. */
export const read = (functionName, ...args) => client.readContract({ address: record.exchange, abi, functionName, args });
export const usdc = (raw) => `${Number(formatUnits(raw, 6)).toLocaleString('en-US', { maximumFractionDigits: 6 })} USDC`;
