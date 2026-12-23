import { decodeEventLog, erc20Abi, type Abi, type Account, type Address, type Hash, type PublicClient, type WalletClient } from 'viem';
import { ARC_USDC_ADDRESS } from '@/lib/v2_1-trade';
import { intentFundingPlan, PublishPendingError, RECEIPT_TIMEOUT_MS, type CreatedBatch, type IntentMarket, type OnChainTerms, type PublishDeps } from '@/lib/x-intents-publish';

/**
 * The chain side of publishing X Intents (mainnet plan PR 12), shared by the testnet publish job and the console's
 * mainnet creation. It knows one factory and one creator account; what may be published is decided by the callers.
 */
export type PublisherChain = {
  client: PublicClient;
  wallet: WalletClient;
  account: Account;
  factory: Address;
  factoryAbi: Abi;
  marketAbi: Abi;
  createdEvent: string;
  /** The factory's MarketCreationParams tuple for one market. */
  params: (market: IntentMarket) => object;
  /** Getters read on top of the shared ones when a market found on chain is checked (V3: allowsEarlyClose). */
  readsEarlyClose?: boolean;
  /** Called with the createMarkets hash before its receipt is awaited. */
  onSent?: (hash: Hash) => Promise<void>;
  /** A send that throws may still have reached the network: report it as unknown instead of failed. */
  unclearSendIsUnknown?: boolean;
};

const text = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function chainPublishDeps(c: PublisherChain): Pick<PublishDeps, 'createMarkets' | 'lookupMarkets' | 'readMarketTerms' | 'factory'> {
  const read = (address: Address, abi: Abi, functionName: string, args: unknown[] = []) =>
    c.client.readContract({ address, abi, functionName, args }) as Promise<unknown>;
  return {
    factory: c.factory,
    createMarkets: async (markets): Promise<CreatedBatch> => {
      const { request: simulated } = await c.client.simulateContract({
        account: c.account, address: c.factory, abi: c.factoryAbi, functionName: 'createMarkets', args: [markets.map(c.params)],
      });
      const hash = await c.wallet.writeContract(simulated as Parameters<WalletClient['writeContract']>[0]).catch((error) => {
        throw c.unclearSendIsUnknown ? new PublishPendingError(undefined, text(error)) : error;
      });
      if (c.onSent) await c.onSent(hash).catch((error) => { throw new PublishPendingError(hash, text(error)); });
      // After sending, a failed wait is "unknown", not failed: the next run's marketById check settles it.
      const receipt = await c.client.waitForTransactionReceipt({ hash, confirmations: 1, timeout: RECEIPT_TIMEOUT_MS })
        .catch((error) => { throw new PublishPendingError(hash, text(error)); });
      if (receipt.status !== 'success') throw new Error(`createMarkets transaction reverted: ${hash}`);
      const addresses = new Map<string, Address>();
      for (const log of receipt.logs) {
        try {
          const decoded = decodeEventLog({ abi: c.factoryAbi, data: log.data, topics: log.topics });
          if (decoded.eventName !== c.createdEvent) continue;
          const args = decoded.args as unknown as { marketId: Hash; market: Address };
          addresses.set(String(args.marketId).toLowerCase(), args.market);
        } catch { /* not a factory event */ }
      }
      return { hash, blockNumber: receipt.blockNumber, addresses };
    },
    lookupMarkets: async (marketIds) => new Map(await Promise.all(marketIds.map(async (id) => [
      id.toLowerCase(), await read(c.factory, c.factoryAbi, 'marketById', [id]) as Address,
    ] as const))),
    // Read-only (independent audit, phase 8): a market found by its id is checked against the intent before it is recorded.
    readMarketTerms: async (address): Promise<OnChainTerms> => {
      const get = (functionName: string) => read(address, c.marketAbi, functionName);
      const [marketId, factory, closeTime, termsHash, resolutionSourceHash, ancillaryDataHash, categoryId, oraclePolicyId, allowsEarlyClose] = await Promise.all([
        get('marketId'), get('factory'), get('closeTime'), get('termsHash'), get('resolutionSourceHash'), get('ancillaryDataHash'),
        get('categoryId'), get('oraclePolicyId'), c.readsEarlyClose ? get('allowsEarlyClose') : undefined,
      ]);
      return {
        marketId: marketId as Hash, factory: factory as Address, closeTime: BigInt(closeTime as bigint | number), termsHash: termsHash as Hash,
        resolutionSourceHash: resolutionSourceHash as Hash, ancillaryDataHash: ancillaryDataHash as Hash,
        categoryId: Number(categoryId), oraclePolicyId: Number(oraclePolicyId),
        ...(c.readsEarlyClose ? { allowsEarlyClose: allowsEarlyClose as boolean } : {}),
      };
    },
  };
}

/**
 * The factory pulls oracleReward + initialLiquidity per market from the creator with transferFrom: checks the balance
 * and approves exactly what this unit needs. Null when funded; a reason leaves the rows approved for the next try.
 */
export async function fundUnit(c: Pick<PublisherChain, 'client' | 'wallet' | 'account' | 'factory'>, input: {
  amount: bigint; marketCount: number; gasReserve?: bigint;
  /** False when approve and createMarkets no longer both fit in the time left: a unit is never cut off between them. */
  timeForApprove: () => boolean;
}): Promise<string | null> {
  if (input.amount <= 0n) return null;
  const owner = c.account.address;
  const [balance, allowance] = await Promise.all([
    c.client.readContract({ address: ARC_USDC_ADDRESS, abi: erc20Abi, functionName: 'balanceOf', args: [owner] }),
    c.client.readContract({ address: ARC_USDC_ADDRESS, abi: erc20Abi, functionName: 'allowance', args: [owner, c.factory] }),
  ]);
  const funding = intentFundingPlan({ ...input, balance, allowance });
  // Short on USDC is not the intent's fault: it stays approved and is tried again next run.
  if (!funding.ok) return funding.reason;
  if (!funding.needsApprove) return null;
  if (!input.timeForApprove()) return 'time budget: next run';
  // An approve that fails or is not confirmed skips this unit only; it must not abort the run and lose what earlier
  // units already published.
  const approveError = await (async () => {
    const approveHash = await c.wallet.writeContract({
      chain: c.wallet.chain, account: c.account, address: ARC_USDC_ADDRESS, abi: erc20Abi, functionName: 'approve', args: [c.factory, funding.total],
    });
    const approval = await c.client.waitForTransactionReceipt({ hash: approveHash, confirmations: 1, timeout: RECEIPT_TIMEOUT_MS });
    return approval.status === 'success' ? null : `USDC approve reverted: ${approveHash}`;
  })().catch(text);
  return approveError ? `approve not confirmed: ${approveError}`.replace(/\s+/g, ' ').slice(0, 200) : null;
}
