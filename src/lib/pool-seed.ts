import { encodeFunctionData, erc20Abi, parseAbi, type Abi, type Address, type Hex } from 'viem';
import { ARCSIGNAL_MARKET_V2_1_ABI, PREDICTION_MARKET_AMM_V2_1_ABI } from '@/lib/contracts-v2_1';
import { v2YesProbability } from '@/lib/market-insight';
import { minAfterSlippage } from '@/lib/v2-trade-ui';
import { ARC_USDC_ADDRESS } from '@/lib/v2_1-trade';

/**
 * Adding seed to a market's pool after it was created, and taking it back out. Pure. A deposit mints YES + NO pairs
 * with USDC and puts them in the pool. One pair is always worth 1 USDC until the result, so pairs the wallet already
 * holds (a deposit that stopped half way) are used before any new USDC.
 */
export const MIN_SEED_USDC = 1_000_000n;
/** PredictionMarketAMM MINIMUM_LIQUIDITY: shares the first deposit locks for good (0.001 USDC). */
const LOCKED_SHARES = 1_000n;

export type Pool = { yes: bigint; no: bigint; supply: bigint };
export type SeedPlan = { yes: bigint; no: bigint; mint: bigint; minShares: bigint };
export type Held = { yes: bigint; no: bigint };
export type WithdrawPlan = { shares: bigint; minYes: bigint; minNo: bigint; redeem: bigint; left: Held };
type Contracts = { market: Address; amm: Address; account: Address };
export type ContractCall = { address: Address; abi: Abi; functionName: string; args: readonly unknown[] };

/** The market's protocol fee on a mint, rounded up like protocolFeeFor() does. */
export const mintFee = (mint: bigint, feeBps: bigint): bigint => (mint * feeBps + 9_999n) / 10_000n;

/** The market's calls, with the cap error its factory throws, so going over a limit can be explained. */
const MARKET_ABI = [...ARCSIGNAL_MARKET_V2_1_ABI, ...parseAbi(['error ExposureLimitExceeded()'])] as Abi;

const smaller = (a: bigint, b: bigint) => (a < b ? a : b);

/** Above this price for one side, adding seed needs a yes. Up to it, a price that goes back to 50/50 takes at most 9% of the seed. */
const UNEVEN_ABOVE = 0.75;
/** A confirmation holds while the price stays within 2 cents of the one that was confirmed. */
const CONFIRMED_WITHIN = 0.02;

/** A pool with money in it whose price is far from 50/50. */
export function poolUneven(pool: Pool): boolean {
  const yes = pool.supply === 0n ? null : v2YesProbability(pool.yes, pool.no);
  return yes !== null && Math.max(yes, 1 - yes) > UNEVEN_ABOVE;
}

/**
 * What to put in. An empty pool takes equal sides and opens at 50/50, with an exact minimum, so the deposit reverts if
 * someone else opened the pool first. A pool with money in it is joined at its own price: the side it needs less of
 * is trimmed and stays in the wallet, because the pool would keep the extra without giving shares for it.
 * `price` (V3 markets): refuse a pool far from 50/50 unless `confirmed` is the YES price it has now.
 */
export function planSeed({ amount, pool, pairsHeld, price }: { amount: bigint; pool: Pool; pairsHeld: bigint; price?: { confirmed: number | null } }): SeedPlan | null {
  if (amount < MIN_SEED_USDC) return null;
  if (price && poolUneven(pool) && !priceConfirmed(pool, price.confirmed)) return null;
  const mint = amount > pairsHeld ? amount - pairsHeld : 0n;
  if (pool.supply === 0n) return { yes: amount, no: amount, mint, minShares: amount - LOCKED_SHARES };
  if (pool.yes <= 0n || pool.no <= 0n) return null;
  const larger = pool.yes > pool.no ? pool.yes : pool.no;
  const yes = amount * pool.yes / larger;
  const no = amount * pool.no / larger;
  const minShares = minAfterSlippage(smaller(yes * pool.supply / pool.yes, no * pool.supply / pool.no));
  return yes > 0n && no > 0n && minShares > 0n ? { yes, no, mint, minShares } : null;
}

/** Whether this is the YES price the owner said yes to. */
export function priceConfirmed(pool: Pool, confirmed: number | null): boolean {
  const yes = v2YesProbability(pool.yes, pool.no);
  return yes !== null && confirmed !== null && Math.abs(yes - confirmed) <= CONFIRMED_WITHIN;
}

export function seedCalls(i: Contracts & { yesToken: Address; noToken: Address; plan: SeedPlan; fee: bigint }): ContractCall[] {
  const { plan } = i;
  const approve = (address: Address, spender: Address, amount: bigint): ContractCall => ({ address, abi: erc20Abi as Abi, functionName: 'approve', args: [spender, amount] });
  return [
    ...(plan.mint > 0n ? [
      approve(ARC_USDC_ADDRESS, i.market, plan.mint + i.fee),
      { address: i.market, abi: MARKET_ABI, functionName: 'mintPositions', args: [plan.mint, i.account] },
    ] : []),
    approve(i.yesToken, i.amm, plan.yes),
    approve(i.noToken, i.amm, plan.no),
    { address: i.amm, abi: PREDICTION_MARKET_AMM_V2_1_ABI as Abi, functionName: 'addLiquidity', args: [plan.yes, plan.no, plan.minShares, i.account] },
  ];
}

/**
 * Everything back: the pool share, then every YES + NO pair the wallet then holds into USDC. Before the result a pair is
 * worth exactly 1 USDC, so tokens kept from a one-sided pool are matched up too. After it, only winning tokens pay, by a claim.
 */
export function planWithdraw({ shares, pool, held, settled }: { shares: bigint; pool: Pool; held: Held; settled: boolean }): WithdrawPlan | null {
  const out = (reserve: bigint) => (pool.supply > 0n ? shares * reserve / pool.supply : 0n);
  const [yesOut, noOut] = [out(pool.yes), out(pool.no)];
  const redeem = settled ? 0n : smaller(yesOut + held.yes, noOut + held.no);
  // The pool must return at least what the redeem after it needs; after the result nothing trades, so the exact share.
  const min = (outAmount: bigint, own: bigint) => (settled ? outAmount : redeem > own ? redeem - own : 0n);
  if (shares === 0n && redeem === 0n) return null;
  return {
    shares, minYes: min(yesOut, held.yes), minNo: min(noOut, held.no), redeem,
    left: { yes: yesOut + held.yes - redeem, no: noOut + held.no - redeem },
  };
}

export function withdrawCalls(i: Contracts & { plan: WithdrawPlan }): ContractCall[] {
  const { shares, minYes, minNo, redeem } = i.plan;
  return [
    ...(shares > 0n ? [{ address: i.amm, abi: PREDICTION_MARKET_AMM_V2_1_ABI as Abi, functionName: 'removeLiquidity', args: [shares, minYes, minNo, i.account] }] : []),
    ...(redeem > 0n ? [{ address: i.market, abi: MARKET_ABI, functionName: 'redeemPairs', args: [redeem, i.account] }] : []),
  ];
}

/** The same calls for a Probex account, which sends them all in one confirmation. */
export const encodeCalls = (calls: ContractCall[]): { to: Address; data: Hex }[] =>
  calls.map(({ address, abi, functionName, args }) => ({ to: address, data: encodeFunctionData({ abi, functionName, args }) }));

/**
 * Whether this wallet is offered Add seed. The contracts let anyone add to a pool; this only decides who sees the
 * button, so the public is not invited to take the risk. NEXT_PUBLIC_SEED_WALLETS: public addresses, comma separated.
 */
export function isSeedWallet(address: string | undefined, wallets: string | undefined = process.env.NEXT_PUBLIC_SEED_WALLETS): boolean {
  return Boolean(address) && (wallets ?? '').split(',').some((w) => w.trim().toLowerCase() === address!.toLowerCase());
}
