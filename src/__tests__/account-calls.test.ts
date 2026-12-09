import { describe, expect, it } from 'vitest';
import { decodeFunctionData, erc20Abi, type Address, type Hex } from 'viem';
import { ARCSIGNAL_MARKET_V2_1_ABI, ARCSIGNAL_ROUTER_V2_1_ABI, SETTLEMENT_ORACLE_V2_1_ABI } from '@/lib/contracts-v2_1';
import { SLIPPAGE_BPS } from '@/lib/v2-trade-ui';
import { ARC_USDC_ADDRESS } from '@/lib/v2_1-trade';
import { buyCalls, claimCalls, disputeCalls, sellCalls, withdrawCalls } from '@/lib/account/calls';

const a = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address;
const router = a(1); const market = a(2); const account = a(3); const token = a(4);

describe('account call builders', () => {
  it('buy = approve exactly usdcIn, then router.buy with slippage and recipient', () => {
    const calls = buyCalls({ router, market, buyYes: true, usdcIn: 1_000_000n, quotedOut: 2_000_000n, account, nowSec: 1000 });
    expect(calls).toHaveLength(2);
    expect(calls[0].to).toBe(ARC_USDC_ADDRESS);
    const approve = decodeFunctionData({ abi: erc20Abi, data: calls[0].data });
    expect(approve.functionName).toBe('approve');
    expect(approve.args).toEqual([router, 1_000_000n]);
    expect(calls[1].to).toBe(router);
    const buy = decodeFunctionData({ abi: ARCSIGNAL_ROUTER_V2_1_ABI, data: calls[1].data });
    expect(buy.functionName).toBe('buy');
    const [m, yes, usdcIn, minOut, , recipient] = buy.args as readonly [Address, boolean, bigint, bigint, bigint, Address];
    expect(m).toBe(market); expect(yes).toBe(true); expect(usdcIn).toBe(1_000_000n);
    expect(minOut).toBe(2_000_000n * (10_000n - SLIPPAGE_BPS) / 10_000n);
    expect(recipient).toBe(account);
  });

  it('sell = approve tokensIn to the router, then router.sell', () => {
    const calls = sellCalls({ router, market, token, isYes: false, tokensIn: 5_000_000n, swapIn: 2_000_000n, quotedSwapOut: 1_900_000n, account, nowSec: 1000 });
    expect(calls[0].to).toBe(token);
    const approve = decodeFunctionData({ abi: erc20Abi, data: calls[0].data });
    expect(approve.args).toEqual([router, 5_000_000n]);
    expect(calls[1].to).toBe(router);
    const sell = decodeFunctionData({ abi: ARCSIGNAL_ROUTER_V2_1_ABI, data: calls[1].data });
    expect(sell.functionName).toBe('sell');
    const args = sell.args as readonly [Address, boolean, bigint, bigint, bigint, bigint, Address];
    expect(args[0]).toBe(market); expect(args[1]).toBe(false); expect(args[2]).toBe(5_000_000n); expect(args[3]).toBe(2_000_000n);
    expect(args[6]).toBe(account);
  });

  it('claim is one call to the market', () => {
    const calls = claimCalls(market, { kind: 'winning', amountRaw: '5' } as Parameters<typeof claimCalls>[1], account);
    expect(calls).toHaveLength(1);
    expect(calls[0].to).toBe(market);
    const d = decodeFunctionData({ abi: ARCSIGNAL_MARKET_V2_1_ABI, data: calls[0].data });
    expect(d.functionName).toBe('redeemWinning');
    expect(d.args).toEqual([5n, account]);
  });

  it('dispute = approve bond to the adapter, then disputeOutcome', () => {
    const key = `0x${'ab'.repeat(32)}` as Hex;
    const calls = disputeCalls({ adapter: a(5), bondToken: a(6), bond: 10_000_000n, requestKey: key });
    expect(calls[0].to).toBe(a(6));
    expect(decodeFunctionData({ abi: erc20Abi, data: calls[0].data }).args).toEqual([a(5), 10_000_000n]);
    expect(calls[1].to).toBe(a(5));
    const d = decodeFunctionData({ abi: SETTLEMENT_ORACLE_V2_1_ABI, data: calls[1].data });
    expect(d.functionName).toBe('disputeOutcome');
    expect(d.args).toEqual([key]);
  });

  it('withdraw = USDC.transfer; rejects bad address and zero', () => {
    const calls = withdrawCalls({ to: a(9), amount: 123n });
    expect(calls).toHaveLength(1);
    expect(calls[0].to).toBe(ARC_USDC_ADDRESS);
    const d = decodeFunctionData({ abi: erc20Abi, data: calls[0].data });
    expect(d.functionName).toBe('transfer');
    expect(d.args).toEqual([a(9), 123n]);
    expect(() => withdrawCalls({ to: 'nope' as Address, amount: 1n })).toThrow();
    expect(() => withdrawCalls({ to: a(9), amount: 0n })).toThrow();
  });
});
