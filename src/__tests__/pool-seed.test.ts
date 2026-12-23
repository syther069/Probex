import { readFileSync } from 'node:fs';
import { decodeErrorResult, decodeFunctionData, erc20Abi, toFunctionSelector } from 'viem';
import { describe, expect, it } from 'vitest';
import { ARCSIGNAL_MARKET_V2_1_ABI, PREDICTION_MARKET_AMM_V2_1_ABI } from '@/lib/contracts-v2_1';
import { encodeCalls, isSeedWallet, mintFee, planSeed, planWithdraw, seedCalls, withdrawCalls } from '@/lib/pool-seed';
import { friendlyError } from '@/lib/v2-trade-ui';
import { ARC_USDC_ADDRESS } from '@/lib/v2_1-trade';

const U = 1_000_000n;
const at = (n: number) => `0x${String(n).padStart(40, '0')}` as const;
const [market, amm, yesToken, noToken, account] = [1, 2, 3, 4, 5].map(at);
const contracts = { market, amm, yesToken, noToken, account };
const empty = { yes: 0n, no: 0n, supply: 0n };

/** addLiquidity as the contract computes it (PredictionMarketAMMV2_1.sol). */
const mintedShares = (pool: { yes: bigint; no: bigint; supply: bigint }, yes: bigint, no: bigint) => {
  const [a, b] = [(yes * pool.supply) / pool.yes, (no * pool.supply) / pool.no];
  return a < b ? a : b;
};

describe('planSeed', () => {
  it('an empty pool takes equal YES and NO, so the price opens at 50/50, and accepts no other pool', () => {
    expect(planSeed({ amount: 50n * U, pool: empty, pairsHeld: 0n })).toEqual({ yes: 50n * U, no: 50n * U, mint: 50n * U, minShares: 50n * U - 1_000n });
  });

  it('a stranger who opens the pool first at a bad price makes the signed deposit revert', () => {
    const plan = planSeed({ amount: 50n * U, pool: empty, pairsHeld: 0n })!;
    const skewed = { yes: 1_000n, no: 99_000n, supply: 9_949n };
    expect(mintedShares(skewed, plan.yes, plan.no)).toBeLessThan(plan.minShares);
  });

  it('a pool with money in it is topped up at its own price, and never gives the extra side away', () => {
    const pool = { yes: 20n * U, no: 80n * U, supply: 40n * U };
    const plan = planSeed({ amount: 50n * U, pool, pairsHeld: 0n })!;
    expect(plan).toMatchObject({ yes: 12_500_000n, no: 50n * U, mint: 50n * U });
    const shares = mintedShares(pool, plan.yes, plan.no);
    expect(shares).toBe(25n * U);
    expect(plan.minShares).toBe((shares * 9_750n) / 10_000n);
  });

  it('uses pairs already held first, so a deposit that stopped half way is finished and not paid twice', () => {
    expect(planSeed({ amount: 50n * U, pool: empty, pairsHeld: 50n * U })).toMatchObject({ mint: 0n, yes: 50n * U });
    expect(planSeed({ amount: 50n * U, pool: empty, pairsHeld: 20n * U })).toMatchObject({ mint: 30n * U });
    expect(planSeed({ amount: 50n * U, pool: empty, pairsHeld: 90n * U })).toMatchObject({ mint: 0n });
  });

  it('refuses under 1 USDC and a pool too one-sided to join', () => {
    expect(planSeed({ amount: U - 1n, pool: empty, pairsHeld: 0n })).toBeNull();
    expect(planSeed({ amount: U, pool: { yes: 1n, no: 10_000_000n * U, supply: 3n * U }, pairsHeld: 0n })).toBeNull();
    expect(planSeed({ amount: U, pool: { yes: 0n, no: U, supply: U }, pairsHeld: 0n })).toBeNull();
  });
});

describe('seedCalls', () => {
  it('approves exactly the mint plus its fee, mints, approves both tokens and adds them, all for the depositor', () => {
    const plan = planSeed({ amount: 50n * U, pool: empty, pairsHeld: 0n })!;
    const calls = encodeCalls(seedCalls({ ...contracts, plan, fee: 500_000n }));
    expect(calls.map((c) => c.to)).toEqual([ARC_USDC_ADDRESS, market, yesToken, noToken, amm]);
    expect(decodeFunctionData({ abi: erc20Abi, data: calls[0].data })).toEqual({ functionName: 'approve', args: [market, 50_500_000n] });
    expect(decodeFunctionData({ abi: ARCSIGNAL_MARKET_V2_1_ABI, data: calls[1].data })).toEqual({ functionName: 'mintPositions', args: [50n * U, account] });
    for (const i of [2, 3]) expect(decodeFunctionData({ abi: erc20Abi, data: calls[i].data })).toEqual({ functionName: 'approve', args: [amm, 50n * U] });
    expect(decodeFunctionData({ abi: PREDICTION_MARKET_AMM_V2_1_ABI, data: calls[4].data })).toEqual({ functionName: 'addLiquidity', args: [50n * U, 50n * U, 50n * U - 1_000n, account] });
  });

  it('spends no USDC when the pairs are already held', () => {
    const plan = planSeed({ amount: 50n * U, pool: empty, pairsHeld: 50n * U })!;
    expect(encodeCalls(seedCalls({ ...contracts, plan, fee: 0n })).map((c) => c.to)).toEqual([yesToken, noToken, amm]);
  });
});

it('the mint fee rounds up exactly like the market contract', () => {
  expect(readFileSync('src/contracts/v2_1/ArcSignalMarketV2_1.sol', 'utf8')).toContain('mulDiv(amount, protocolFeeBps, BPS, Math.Rounding.Ceil)');
  expect([mintFee(50n * U, 100n), mintFee(1n, 100n), mintFee(0n, 100n), mintFee(10_001n, 1n)]).toEqual([500_000n, 1n, 0n, 2n]);
});

describe('withdraw', () => {
  const pool = { yes: 20n * U, no: 80n * U, supply: 40n * U };
  const none = { yes: 0n, no: 0n };

  it('before the result: takes the whole share out and turns YES and NO pairs back into USDC', () => {
    const plan = planWithdraw({ shares: 20n * U, pool, held: none, settled: false })!;
    expect(plan).toEqual({ shares: 20n * U, minYes: 10n * U, minNo: 10n * U, redeem: 10n * U, left: { yes: 0n, no: 30n * U } });
    const calls = encodeCalls(withdrawCalls({ ...contracts, plan }));
    expect(decodeFunctionData({ abi: PREDICTION_MARKET_AMM_V2_1_ABI, data: calls[0].data })).toEqual({ functionName: 'removeLiquidity', args: [20n * U, 10n * U, 10n * U, account] });
    expect(decodeFunctionData({ abi: ARCSIGNAL_MARKET_V2_1_ABI, data: calls[1].data })).toEqual({ functionName: 'redeemPairs', args: [10n * U, account] });
    expect(calls).toHaveLength(2);
  });

  it('matches tokens kept from a one-sided pool with what comes out, so one click returns all the USDC there is', () => {
    const plan = planWithdraw({ shares: 20n * U, pool, held: { yes: 30n * U, no: 0n }, settled: false })!;
    expect(plan).toEqual({ shares: 20n * U, minYes: 10n * U, minNo: 40n * U, redeem: 40n * U, left: { yes: 0n, no: 0n } });
  });

  it('after the result: only takes the tokens out, because pairs can no longer be redeemed and the winners are claimed', () => {
    const plan = planWithdraw({ shares: 20n * U, pool, held: { yes: 5n * U, no: 5n * U }, settled: true })!;
    expect(plan).toMatchObject({ redeem: 0n, minYes: 10n * U, minNo: 40n * U });
    expect(withdrawCalls({ ...contracts, plan }).map((c) => c.functionName)).toEqual(['removeLiquidity']);
  });

  it('returns the USDC of a deposit that stopped before it reached the pool', () => {
    const plan = planWithdraw({ shares: 0n, pool: empty, held: { yes: 50n * U, no: 50n * U }, settled: false })!;
    expect(withdrawCalls({ ...contracts, plan }).map((c) => [c.functionName, c.args[0]])).toEqual([['redeemPairs', 50n * U]]);
    expect(planWithdraw({ shares: 0n, pool: empty, held: none, settled: false })).toBeNull();
    expect(planWithdraw({ shares: 0n, pool: empty, held: { yes: 5n, no: 5n }, settled: true })).toBeNull();
  });
});

describe('who sees the button', () => {
  it('only the listed wallets; nobody when the setting is empty', () => {
    expect(isSeedWallet(account, undefined)).toBe(false);
    expect(isSeedWallet(account, '')).toBe(false);
    expect(isSeedWallet(undefined, account)).toBe(false);
    const mixed = '0xAbCdEf0000000000000000000000000000000001';
    expect(isSeedWallet(mixed.toLowerCase(), ` ${account} , ${mixed} `)).toBe(true);
    expect(isSeedWallet(at(9), `${account},${mixed}`)).toBe(false);
  });
});

it('names the cap error the factory throws through the market', () => {
  const plan = planSeed({ amount: 50n * U, pool: empty, pairsHeld: 0n })!;
  const mint = seedCalls({ ...contracts, plan, fee: 0n })[1];
  expect(decodeErrorResult({ abi: mint.abi, data: toFunctionSelector('ExposureLimitExceeded()') }).errorName).toBe('ExposureLimitExceeded');
});

it('the pool contract still locks the 1,000 shares the plan allows for, and a cap error is explained', () => {
  const source = readFileSync('src/contracts/v2_1/PredictionMarketAMMV2_1.sol', 'utf8');
  expect(source).toMatch(/MINIMUM_LIQUIDITY = 1_?000;/);
  expect(source).toContain('shares = root - MINIMUM_LIQUIDITY');
  expect(friendlyError(new Error('reverted with ExposureLimitExceeded()'))).toMatch(/limit/);
});
