/**
 * The limits of the exchange contract: one order, one market, all markets. The server refuses only an order above the first. A
 * full market does not refuse: orders wait, because a new pair of YES and NO would need room. So the page has to say it, and it
 * reads the numbers from the contract itself.
 */
import { parseAbi, type Address, type PublicClient } from 'viem';
import { LOT } from './trade';
import { amountText } from './words';

export type LimitsNow = {
  order: bigint; market: bigint; total: bigint;
  /** USDC in all bets now. */
  totalLocked: bigint;
};

const ABI = parseAbi(['function limits() view returns (uint128 order, uint128 market, uint128 total)', 'function totalLocked() view returns (uint256)']);

export async function readLimits(client: Pick<PublicClient, 'readContract'>, exchange: Address): Promise<LimitsNow> {
  const [[order, market, total], totalLocked] = await Promise.all([
    client.readContract({ address: exchange, abi: ABI, functionName: 'limits' }),
    client.readContract({ address: exchange, abi: ABI, functionName: 'totalLocked' }),
  ]);
  return { order, market, total, totalLocked };
}

/** How many new pairs fit, at 1 USDC each, and which limit comes first. */
export function roomLeft(limits: LimitsNow, locked: bigint): { left: bigint; full: 'market' | 'total' } {
  const here = limits.market - locked; const all = limits.total - limits.totalLocked;
  const left = here <= all ? here : all;
  return { left: left > 0n ? left : 0n, full: here <= all ? 'market' : 'total' };
}

/** What a full market means, for an order that wants to buy. Null while there is room. */
export function fullNote(limits: LimitsNow | null, locked: bigint, unit: string): string | null {
  if (!limits) return null;
  const { left, full } = roomLeft(limits, locked);
  if (left >= LOT) return null;
  return full === 'market' ? `This market is full: it can hold ${amountText(limits.market, unit)} for now.` : `All markets together are full: they can hold ${amountText(limits.total, unit)} for now.`;
}

/** The sentence under a buy that does not fit, before anything is signed. Selling needs no room. */
export function limitNote({ buy, tokens, limits, locked, unit }: { buy: boolean; tokens: bigint; limits: LimitsNow | null; locked: bigint; unit: string }): string | null {
  if (!buy || !limits) return null;
  const full = fullNote(limits, locked, unit);
  if (full) return `${full} You can still buy from somebody who sells. If nobody does, your order waits and your USDC stays in your wallet.`;
  const { left, full: which } = roomLeft(limits, locked);
  if (tokens <= left) return null;
  return `Only ${amountText(left, unit)} more fit in ${which === 'market' ? 'this market' : 'all markets together'} for now, so part of your order may wait. Your USDC stays in your wallet until it is matched.`;
}
