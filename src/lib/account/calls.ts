import { encodeFunctionData, erc20Abi, isAddress, type Address, type Hex } from 'viem';
import { ARCSIGNAL_MARKET_V2_1_ABI, ARCSIGNAL_ROUTER_V2_1_ABI, SETTLEMENT_ORACLE_V2_1_ABI } from '@/lib/contracts-v2_1';
import { ARC_USDC_ADDRESS, routerBuyArgs, routerSellArgs } from '@/lib/v2_1-trade';
import { claimArgs, type ClaimInfo } from '@/lib/v2_1-claim';

/** One call inside a user operation. */
export type AccountCall = { to: Address; data: Hex; value?: bigint };

const approve = (token: Address, spender: Address, amount: bigint): AccountCall => ({
  to: token,
  data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, amount] }),
});

export function buyCalls(i: {
  router: Address; market: Address; buyYes: boolean; usdcIn: bigint; quotedOut: bigint; account: Address; nowSec: number;
}): AccountCall[] {
  const args = routerBuyArgs({ market: i.market, buyYes: i.buyYes, usdcIn: i.usdcIn, quotedOut: i.quotedOut, recipient: i.account, nowSec: i.nowSec });
  return [
    approve(ARC_USDC_ADDRESS, i.router, i.usdcIn),
    { to: i.router, data: encodeFunctionData({ abi: ARCSIGNAL_ROUTER_V2_1_ABI, functionName: 'buy', args: [...args] }) },
  ];
}

export function sellCalls(i: {
  router: Address; market: Address; token: Address; isYes: boolean; tokensIn: bigint; swapIn: bigint;
  quotedSwapOut: bigint; account: Address; nowSec: number;
}): AccountCall[] {
  const args = routerSellArgs({
    market: i.market, isYes: i.isYes, tokensIn: i.tokensIn, swapIn: i.swapIn, quotedSwapOut: i.quotedSwapOut,
    recipient: i.account, nowSec: i.nowSec,
  });
  return [
    approve(i.token, i.router, i.tokensIn),
    { to: i.router, data: encodeFunctionData({ abi: ARCSIGNAL_ROUTER_V2_1_ABI, functionName: 'sell', args: [...args] }) },
  ];
}

export function claimCalls(market: Address, claim: ClaimInfo, account: Address): AccountCall[] {
  const { functionName, args } = claimArgs(claim, account);
  const data = functionName === 'redeemWinning'
    ? encodeFunctionData({ abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName, args: [...args] as [bigint, Address] })
    : encodeFunctionData({ abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName, args: [...args] as [bigint, bigint, Address] });
  return [{ to: market, data }];
}

export function disputeCalls(i: { adapter: Address; bondToken: Address; bond: bigint; requestKey: Hex }): AccountCall[] {
  return [
    approve(i.bondToken, i.adapter, i.bond),
    { to: i.adapter, data: encodeFunctionData({ abi: SETTLEMENT_ORACLE_V2_1_ABI, functionName: 'disputeOutcome', args: [i.requestKey] }) },
  ];
}

export function withdrawCalls(i: { to: Address; amount: bigint }): AccountCall[] {
  if (!isAddress(i.to)) throw new Error('Enter a valid Arc address');
  if (i.amount <= 0n) throw new Error('Enter an amount');
  return [{ to: ARC_USDC_ADDRESS, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [i.to, i.amount] }) }];
}
