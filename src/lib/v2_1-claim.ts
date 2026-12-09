import type { Address, Hash, PublicClient, WalletClient } from 'viem';
import { ARCSIGNAL_MARKET_V2_1_ABI } from './contracts-v2_1';
import type { PortfolioPosition } from './v2_1-portfolio';

/** The claim the Portfolio API returns for a market the wallet can redeem. Both redeem calls pay only msg.sender's tokens. */
export type ClaimInfo = NonNullable<PortfolioPosition['claim']>;
export type ClaimItem = { marketId: string; marketAddress: string; claim: ClaimInfo };

/** The contract call for a claim: redeemWinning(amount, recipient) or redeemVoided(yes, no, recipient). */
export function claimArgs(claim: ClaimInfo, recipient: Address) {
  if (claim.kind === 'winning') {
    const amount = BigInt(claim.amountRaw);
    if (amount <= 0n) throw new Error('Nothing to redeem for this market.');
    return { functionName: 'redeemWinning' as const, args: [amount, recipient] as const };
  }
  const yes = BigInt(claim.yesRaw);
  const no = BigInt(claim.noRaw);
  if (BigInt(claim.payoutRaw) <= 0n || yes + no <= 0n) throw new Error('Nothing to redeem for this market.');
  return { functionName: 'redeemVoided' as const, args: [yes, no, recipient] as const };
}

export function isUserRejection(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const e = current as { code?: unknown; name?: unknown; message?: unknown; cause?: unknown };
    if (e.code === 4001 || e.name === 'UserRejectedRequestError') return true;
    if (typeof e.message === 'string' && /user (rejected|denied)/i.test(e.message)) return true;
    current = e.cause;
  }
  return false;
}

/**
 * Simulate, send and confirm one market's claim. The simulation runs first so a claim that would revert never reaches
 * the wallet. Throws on a failed simulation, a rejected prompt or a failed receipt; returns the transaction hash.
 */
export async function sendClaim(input: {
  publicClient: PublicClient;
  walletClient: WalletClient;
  account: Address;
  item: ClaimItem;
}): Promise<Hash> {
  const { publicClient, walletClient, account, item } = input;
  const { functionName, args } = claimArgs(item.claim, account);
  const marketAddress = item.marketAddress as Address;
  const { request } = await publicClient.simulateContract({
    account,
    address: marketAddress,
    abi: ARCSIGNAL_MARKET_V2_1_ABI,
    functionName,
    args,
  } as Parameters<PublicClient['simulateContract']>[0]);
  const hash = await walletClient.writeContract(request as Parameters<WalletClient['writeContract']>[0]);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success' || receipt.to?.toLowerCase() !== marketAddress.toLowerCase()) {
    throw new Error('The redemption was not finalized successfully on Probex.');
  }
  return hash;
}

export type ClaimAllProgress = { index: number; total: number; marketId: string };
export type ClaimAllResult = {
  claimed: string[];
  failed: { marketId: string; message: string }[];
  stoppedByUser: boolean;
  /** Markets not attempted because the user rejected an earlier prompt. */
  skipped: string[];
};

/**
 * Claim every item in turn, one wallet confirmation each. A rejected prompt stops the run and leaves the rest
 * untouched; any other failure is recorded and the run continues with the next market.
 */
export async function runClaimAll(
  items: ClaimItem[],
  claimOne: (item: ClaimItem) => Promise<unknown>,
  onProgress?: (progress: ClaimAllProgress) => void,
): Promise<ClaimAllResult> {
  const result: ClaimAllResult = { claimed: [], failed: [], stoppedByUser: false, skipped: [] };
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    onProgress?.({ index: i + 1, total: items.length, marketId: item.marketId });
    try {
      await claimOne(item);
      result.claimed.push(item.marketId);
    } catch (error) {
      if (isUserRejection(error)) {
        result.stoppedByUser = true;
        result.skipped = items.slice(i + 1).map((rest) => rest.marketId);
        break;
      }
      result.failed.push({ marketId: item.marketId, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return result;
}
