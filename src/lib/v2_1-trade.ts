import { SLIPPAGE_BPS } from '@/lib/v2-trade-ui';

/**
 * V2.1 trading through ArcSignalRouterV2_1 (rebuild plan Phase 4): every trade carries a deadline and a minimum
 * output; a buy can be paid with one EIP-3009 signature (no approval transaction). Pure helpers for the modals.
 */
export const TRADE_DEADLINE_SECONDS = 600;
/** Arc USDC: same address on mainnet and testnet; EIP-712 domain name "USDC", version "2" (docs.arc.io). */
export const ARC_USDC_ADDRESS = '0x3600000000000000000000000000000000000000' as const;

type Hex = `0x${string}`;
const BPS = 10_000n;
const lessSlippage = (amount: bigint) => amount * (BPS - SLIPPAGE_BPS) / BPS;

export function routerBuyArgs(input: {
  market: Hex; buyYes: boolean; usdcIn: bigint; quotedOut: bigint; recipient: Hex; nowSec: number;
}) {
  return [
    input.market, input.buyYes, input.usdcIn, lessSlippage(input.quotedOut),
    BigInt(input.nowSec + TRADE_DEADLINE_SECONDS), input.recipient,
  ] as const;
}

/** `swapIn` comes from planSell; the USDC received is the smaller of what is kept and what the swap returns. */
export function routerSellArgs(input: {
  market: Hex; isYes: boolean; tokensIn: bigint; swapIn: bigint; quotedSwapOut: bigint; recipient: Hex; nowSec: number;
}) {
  const kept = input.tokensIn - input.swapIn;
  const pairs = kept < input.quotedSwapOut ? kept : input.quotedSwapOut;
  return [
    input.market, input.isYes, input.tokensIn, input.swapIn, lessSlippage(pairs),
    BigInt(input.nowSec + TRADE_DEADLINE_SECONDS), input.recipient,
  ] as const;
}

/** Typed data the user signs so the router can pull USDC with receiveWithAuthorization (EIP-3009). */
export function receiveAuthorizationTypedData(input: { from: Hex; router: Hex; value: bigint; chainId: number; nowSec: number; nonce: Hex }) {
  return {
    domain: { name: 'USDC', version: '2', chainId: input.chainId, verifyingContract: ARC_USDC_ADDRESS },
    primaryType: 'ReceiveWithAuthorization' as const,
    types: {
      ReceiveWithAuthorization: [
        { name: 'from', type: 'address' },
        { name: 'to', type: 'address' },
        { name: 'value', type: 'uint256' },
        { name: 'validAfter', type: 'uint256' },
        { name: 'validBefore', type: 'uint256' },
        { name: 'nonce', type: 'bytes32' },
      ],
    },
    message: {
      from: input.from, to: input.router, value: input.value,
      validAfter: 0n, validBefore: BigInt(input.nowSec + TRADE_DEADLINE_SECONDS), nonce: input.nonce,
    },
  };
}

const utcTime = (sec: number) => new Date(sec * 1000).toISOString().slice(11, 16);

/** Whether a V2.1 market still trades, and the line to show (cutoff time, or closed early). */
export function tradingStatus(input: { closeTime: number; tradingCutoff: number; closedEarlyAt: number | null; nowSec: number }) {
  if (input.closedEarlyAt) return { open: false, text: 'Trading closed early: the source market has settled.' };
  const cutoffAt = input.closeTime - input.tradingCutoff;
  return input.nowSec < cutoffAt
    ? { open: true, text: `Trading closes at ${utcTime(cutoffAt)} UTC` }
    : { open: false, text: `Trading closed at ${utcTime(cutoffAt)} UTC, before the market closes.` };
}

/** Current time in seconds and a fresh EIP-3009 nonce (called from event handlers, never during render). */
export const nowSeconds = () => Math.floor(Date.now() / 1000);
export const randomNonce = (): Hex =>
  `0x${Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('')}`;
