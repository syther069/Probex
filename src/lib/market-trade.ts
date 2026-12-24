import { erc20Abi, parseAbi, parseEventLogs, parseSignature, type Abi, type Address, type Hash, type Hex, type Log, type PublicClient, type WalletClient } from 'viem';
import { ARCSIGNAL_MARKET_V2_1_ABI, ARCSIGNAL_ROUTER_V2_1_ABI, PREDICTION_MARKET_AMM_V2_1_ABI } from './contracts-v2_1';
import { buyProblem, type BuyCheck } from './trade-limits';
import type { TradeNetwork } from './trade-network';
import { claimFor, type Claim } from './v2_1-portfolio';
import { MARKET_SETTLEMENT_ABI, SETTLEMENT_ORACLE_V2_ABI } from './settlement-oracle-abi';
import { ARC_USDC_ADDRESS, TRADE_DEADLINE_SECONDS, randomNonce, receiveAuthorizationTypedData } from './v2_1-trade';
import { planSell } from './v2-market-math';
import { PlainError, minAfterSlippage } from './v2-trade-ui';

/**
 * Buy, sell, merge and claim on a V3 market from a connected wallet (mainnet plan PR 13). Real money, so every write:
 * checks that the network is open and the wallet is on it, reads the market again from the chain, asks the factory
 * whether the market is ours, approves exactly the amount used, simulates before the wallet is asked, and trusts only the
 * contract's own event for the result. V3 kept the router, AMM and token ABIs of V2.1 (scripts/export-v3-abis.mjs).
 */
export type TradeContext = {
  trade: Pick<TradeNetwork, 'chain' | 'factory' | 'router' | 'live'>;
  market: Address;
  publicClient: PublicClient;
  walletClient: WalletClient;
  account: Address;
};
export type TradeStep = 'checking' | 'signing' | 'approving' | 'confirming' | 'waiting';

const FACTORY = parseAbi(['function isRegisteredMarket(address market) view returns (bool)']);
/** Errors the market, its factory, the pool and the tokens can throw through a router call, so a refusal can be explained. */
const ERRORS = parseAbi([
  'error ExposureLimitExceeded()', 'error ExposurePaused()', 'error TradingClosed()', 'error InvalidState()', 'error MarketUnavailable()',
  'error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)',
  'error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed)',
]);
const ROUTER = [...ARCSIGNAL_ROUTER_V2_1_ABI, ...ERRORS] as Abi;
const MARKET = ARCSIGNAL_MARKET_V2_1_ABI;
const AMM = PREDICTION_MARKET_AMM_V2_1_ABI;

const RESOLVED = 2;
const VOIDED = 3;
const OUTCOMES = [null, 'YES', 'NO', null] as const;

export type MarketSnapshot = {
  /** Trading is open: before the cutoff, not closed and not paused. */
  open: boolean;
  settled: boolean;
  outcome: 'YES' | 'NO' | null;
  voided: boolean;
  yesToken: Address;
  noToken: Address;
  amm: Address;
  reserves: { yes: bigint; no: bigint };
  /** Fee on the USDC of a buy, and the pool's own two fees. */
  fees: { mint: bigint; protocol: bigint; lp: bigint };
  balances: { usdc: bigint; yes: bigint; no: bigint };
};

/** The market as it is on chain now. Refuses a market the network's factory does not know. */
export async function readMarket(ctx: Pick<TradeContext, 'trade' | 'market' | 'publicClient'> & { account?: Address }): Promise<MarketSnapshot> {
  const { publicClient: client, market, account, trade } = ctx;
  if (!trade.factory) throw new PlainError('Trading on this network is not set up yet.');
  const m = { address: market, abi: MARKET } as const;
  if (!await client.readContract({ address: trade.factory, abi: FACTORY, functionName: 'isRegisteredMarket', args: [market] })) {
    throw new PlainError('This market is not a Probex market on this network, so nothing was sent.');
  }
  const [open, state, outcome, yesToken, noToken, amm, mint] = await Promise.all([
    client.readContract({ ...m, functionName: 'tradingOpen' }), client.readContract({ ...m, functionName: 'marketState' }),
    client.readContract({ ...m, functionName: 'outcome' }), client.readContract({ ...m, functionName: 'yesToken' }),
    client.readContract({ ...m, functionName: 'noToken' }), client.readContract({ ...m, functionName: 'amm' }),
    client.readContract({ ...m, functionName: 'protocolFeeBps' }),
  ]);
  const p = { address: amm, abi: AMM } as const;
  const balance = (token: Address) => (account ? client.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [account] }) : 0n);
  const [reserves, protocol, lp, usdc, yes, no] = await Promise.all([
    client.readContract({ ...p, functionName: 'reserves' }), client.readContract({ ...p, functionName: 'protocolFeeBps' }),
    client.readContract({ ...p, functionName: 'lpFeeBps' }), balance(ARC_USDC_ADDRESS), balance(yesToken), balance(noToken),
  ]);
  return {
    open, settled: Number(state) >= RESOLVED, voided: Number(state) === VOIDED, outcome: OUTCOMES[Number(outcome)] ?? null,
    yesToken, noToken, amm, reserves: { yes: reserves[0], no: reserves[1] },
    fees: { mint: BigInt(mint), protocol: BigInt(protocol), lp: BigInt(lp) }, balances: { usdc, yes, no },
  };
}

/** Stops before any approval when the factory does not know the market, or the pool is not the market's own pool. */
export async function assertOwnPool(ctx: Pick<TradeContext, 'trade' | 'market' | 'publicClient'>, amm: Address): Promise<void> {
  if ((await readMarket(ctx)).amm.toLowerCase() !== amm.toLowerCase()) throw new PlainError('This pool does not belong to this market, so nothing was sent.');
}

/** What `usdcIn` buys right now, from the router itself. Zero when the pool is empty. */
export async function quoteBuy(ctx: Pick<TradeContext, 'trade' | 'market' | 'publicClient'>, buyYes: boolean, usdcIn: bigint): Promise<bigint> {
  if (!ctx.trade.router || usdcIn <= 0n) return 0n;
  const [, tokensOut] = await ctx.publicClient.readContract({
    address: ctx.trade.router, abi: ARCSIGNAL_ROUTER_V2_1_ABI, functionName: 'quoteBuy', args: [ctx.market, buyYes, usdcIn],
  });
  return tokensOut;
}

/**
 * How to sell `tokensIn`: swap the smallest part that makes equal YES and NO, then turn the pairs into USDC. The router
 * does both in one transaction, so no cushion is needed in the swap; `minUsdc` protects the seller instead.
 */
export function planRouterSell(live: Pick<MarketSnapshot, 'reserves' | 'fees'>, sellYes: boolean, tokensIn: bigint) {
  const plan = planSell({
    amount: tokensIn, reserveHeld: sellYes ? live.reserves.yes : live.reserves.no, reserveOther: sellYes ? live.reserves.no : live.reserves.yes,
    protocolFeeBps: live.fees.protocol, lpFeeBps: live.fees.lp, slippageBps: 0n,
  });
  return plan && { swapIn: plan.swapIn, usdc: plan.pairs, minUsdc: minAfterSlippage(plan.pairs) };
}

/** The network is open for trades and the wallet is on it. Every write starts here. */
export async function assertWritable({ trade, walletClient }: Pick<TradeContext, 'walletClient'> & { trade: Pick<TradeNetwork, 'chain' | 'live'> }): Promise<void> {
  if (!trade.live) throw new PlainError('Arc mainnet is not open on this site yet, so nothing was sent.');
  if (await walletClient.getChainId() !== trade.chain.id) throw new PlainError(`Your wallet is on another network. Switch it to ${trade.chain.name} and try again.`);
}

async function ready(ctx: TradeContext): Promise<{ live: MarketSnapshot; router: Address; deadline: bigint; nowSec: number }> {
  const { trade, publicClient } = ctx;
  await assertWritable(ctx);
  if (!trade.router) throw new PlainError('Trading on this network is not set up yet.');
  // The chain's own clock: a wrong clock on the user's device must not make a trade expire, or last too long.
  const [live, block] = await Promise.all([readMarket(ctx), publicClient.getBlock()]);
  const nowSec = Number(block.timestamp);
  return { live, router: trade.router, nowSec, deadline: BigInt(nowSec + TRADE_DEADLINE_SECONDS) };
}

type Call = { address: Address; abi: Abi; functionName: string; args: readonly unknown[] };

/** Simulate, then send, then wait. A call that would fail never reaches the wallet, and the wallet must be on `chain`. */
export async function sendCall(
  ctx: { publicClient: PublicClient; walletClient: WalletClient; account: Address; trade: Pick<TradeNetwork, 'chain'> }, call: Call, onSent?: (hash: Hash) => void,
): Promise<{ hash: Hash; logs: Log[] }> {
  const { publicClient, walletClient, account, trade } = ctx;
  const { request } = await publicClient.simulateContract({ account, ...call } as Parameters<PublicClient['simulateContract']>[0]);
  const hash = await walletClient.writeContract({ ...request, account, chain: trade.chain } as Parameters<WalletClient['writeContract']>[0]);
  onSent?.(hash);
  // Once it is sent it can still go through, so a lost connection here must never read as "nothing happened".
  const receipt = await publicClient.waitForTransactionReceipt({ hash }).catch(() => {
    throw new PlainError('Your transaction was sent, but Arc has not confirmed it here yet. Check your wallet activity before you try again, so you do not pay twice.');
  });
  if (receipt.status !== 'success') throw new PlainError('The transaction failed on Arc, so nothing changed. Try again.');
  return { hash, logs: receipt.logs };
}

/** The contract's own event for this call. Without it the result is unknown, so it is not reported as done. */
function eventOf<T>(logs: Log[], address: Address, abi: Abi, eventName: string): T {
  const found = parseEventLogs({ abi, logs, eventName }).find((log) => log.address.toLowerCase() === address.toLowerCase());
  if (!found) throw new PlainError('The transaction went through, but its result could not be read. Check your position before you try again.');
  return (found as unknown as { args: T }).args;
}

/** One signature that lets the router take exactly `value` USDC once, or null when this wallet cannot sign that way. */
async function signUsdc(ctx: TradeContext, router: Address, value: bigint, nowSec: number) {
  // USDC asks a wallet that is a contract to check the signature itself, and the router's form has no room for that.
  const code = await ctx.publicClient.getCode({ address: ctx.account });
  if (code && code !== '0x') return null;
  const nonce = randomNonce();
  const typed = receiveAuthorizationTypedData({ from: ctx.account, router, value, chainId: ctx.trade.chain.id, nowSec, nonce });
  const signature: Hex = await ctx.walletClient.signTypedData({ account: ctx.account, ...typed });
  if (signature.length !== 132) return null; // not a plain 65-byte signature: a smart wallet that is not deployed yet
  const { r, s, v, yParity } = parseSignature(signature);
  return { validAfter: typed.message.validAfter, validBefore: typed.message.validBefore, nonce, v: Number(v ?? 27n + BigInt(yParity)), r, s };
}

async function approveExact(ctx: TradeContext, token: Address, spender: Address, amount: bigint, onStep?: (step: TradeStep) => void) {
  const allowance = await ctx.publicClient.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [ctx.account, spender] });
  if (allowance >= amount) return;
  onStep?.('approving');
  await sendCall(ctx, { address: token, abi: erc20Abi as Abi, functionName: 'approve', args: [spender, amount] }, () => onStep?.('waiting'));
}

/**
 * Buys YES or NO with `usdcIn`. `minTokensOut` comes from the quote the user agreed to, never from a newer one. `check`
 * says what this wallet may still buy today (buy-check.ts); without an answer nothing is sent. Only buys ask it.
 */
export async function sendBuy(ctx: TradeContext, input: {
  buyYes: boolean; usdcIn: bigint; minTokensOut: bigint; check: () => Promise<BuyCheck>; onStep?: (step: TradeStep) => void;
}) {
  const { buyYes, usdcIn, minTokensOut, check, onStep } = input;
  const wrongAmount = buyProblem(usdcIn, null);
  if (wrongAmount) throw new PlainError(wrongAmount);
  if (minTokensOut <= 0n) throw new PlainError('There is no price for this trade right now. Try again in a moment.');
  onStep?.('checking');
  await assertWritable(ctx);
  const limits = await check().catch(() => { throw new PlainError('The limits for this wallet could not be checked, so nothing was sent. Try again in a moment. You can still sell and claim.'); });
  const overLimit = buyProblem(usdcIn, limits);
  if (overLimit) throw new PlainError(overLimit);
  const { live, router, deadline, nowSec } = await ready(ctx);
  if (!live.open) throw new PlainError('Trading on this market is closed or paused, so nothing was sent.');
  if (live.balances.usdc < usdcIn) throw new PlainError('Insufficient USDC balance for this trade.');
  if (await quoteBuy(ctx, buyYes, usdcIn) < minTokensOut) throw new PlainError('The price moved while you were deciding, so nothing was sent. Check the new price and try again.');
  onStep?.('signing');
  const signed = await signUsdc(ctx, router, usdcIn, nowSec);
  if (!signed) await approveExact(ctx, ARC_USDC_ADDRESS, router, usdcIn, onStep);
  onStep?.('confirming');
  const args = [ctx.market, buyYes, usdcIn, minTokensOut, deadline, ctx.account] as const;
  const { hash, logs } = await sendCall(ctx, {
    address: router, abi: ROUTER, functionName: signed ? 'buyWithAuthorization' : 'buy', args: signed ? [...args, signed] : args,
  }, () => onStep?.('waiting'));
  return { hash, tokensOut: eventOf<{ tokensOut: bigint }>(logs, router, ROUTER, 'Bought').tokensOut };
}

/** Sells `tokensIn` YES or NO for USDC. `minUsdcOut` comes from the quote the user agreed to. */
export async function sendSell(ctx: TradeContext, input: { sellYes: boolean; tokensIn: bigint; minUsdcOut: bigint; onStep?: (step: TradeStep) => void }) {
  const { sellYes, tokensIn, minUsdcOut, onStep } = input;
  onStep?.('checking');
  const { live, router, deadline } = await ready(ctx);
  if (!live.open) throw new PlainError('Trading on this market is closed or paused, so nothing was sent.');
  if (tokensIn <= 0n || tokensIn > (sellYes ? live.balances.yes : live.balances.no)) throw new PlainError('You do not hold that many tokens.');
  const plan = planRouterSell(live, sellYes, tokensIn);
  if (!plan || minUsdcOut <= 0n) throw new PlainError('This amount is too small to sell.');
  if (plan.usdc < minUsdcOut) throw new PlainError('The price moved while you were deciding, so nothing was sent. Check the new price and try again.');
  await approveExact(ctx, sellYes ? live.yesToken : live.noToken, router, tokensIn, onStep);
  onStep?.('confirming');
  const { hash, logs } = await sendCall(ctx, {
    address: router, abi: ROUTER, functionName: 'sell', args: [ctx.market, sellYes, tokensIn, plan.swapIn, minUsdcOut, deadline, ctx.account],
  }, () => onStep?.('waiting'));
  return { hash, usdcOut: eventOf<{ usdcOut: bigint }>(logs, router, ROUTER, 'Sold').usdcOut };
}

/** Turns matching YES + NO back into USDC, 1 for 1 and with no fee. Works until the result, also when trading has closed. */
export async function sendMerge(ctx: TradeContext, onStep?: (step: TradeStep) => void) {
  onStep?.('checking');
  const { live } = await ready(ctx);
  const pairs = live.balances.yes < live.balances.no ? live.balances.yes : live.balances.no;
  if (live.settled) throw new PlainError('This market has its result, so tokens are claimed instead.');
  if (pairs <= 0n) throw new PlainError('You need both YES and NO tokens for this.');
  onStep?.('confirming');
  const { hash } = await sendCall(ctx, { address: ctx.market, abi: MARKET as Abi, functionName: 'redeemPairs', args: [pairs, ctx.account] }, () => onStep?.('waiting'));
  return { hash, usdcOut: pairs };
}

/** What the wallet can claim in this market: winning tokens 1 for 1, or half a USDC for each token of a cancelled one. */
export const claimOf = (live: MarketSnapshot): Claim | null => (live.settled
  ? claimFor(live.voided ? { stage: 'voided' } : { stage: 'resolved', outcome: live.outcome }, live.balances.yes, live.balances.no) : null);

export async function sendMarketClaim(ctx: TradeContext, onStep?: (step: TradeStep) => void) {
  onStep?.('checking');
  const claim = claimOf((await ready(ctx)).live);
  if (!claim) throw new PlainError('There is nothing to claim in this market for this wallet.');
  onStep?.('confirming');
  const { hash, logs } = await sendCall(ctx, claim.kind === 'winning'
    ? { address: ctx.market, abi: MARKET as Abi, functionName: 'redeemWinning', args: [claim.amount, ctx.account] }
    : { address: ctx.market, abi: MARKET as Abi, functionName: 'redeemVoided', args: [claim.yes, claim.no, ctx.account] }, () => onStep?.('waiting'));
  eventOf(logs, ctx.market, MARKET as Abi, claim.kind === 'winning' ? 'WinningsRedeemed' : 'VoidRedemption');
  return { hash, usdcOut: claim.payout };
}
export const ORACLE = [...SETTLEMENT_ORACLE_V2_ABI, ...parseAbi([
  'event OutcomeDisputed(bytes32 indexed requestKey, address indexed disputer, uint128 bond)',
  'event RequestSettled(bytes32 indexed requestKey, address indexed market, int256 price)',
])] as Abi;
const PROPOSED = 2;

/** The proposed result as it is on chain now, from the market's own oracle. Refuses when it is not the one the user saw. */
async function proposal(ctx: TradeContext, seenPrice: bigint) {
  await ready(ctx);
  const m = { address: ctx.market, abi: MARKET_SETTLEMENT_ABI } as const;
  const [oracle, key, block] = await Promise.all([
    ctx.publicClient.readContract({ ...m, functionName: 'oracleAdapter' }), ctx.publicClient.readContract({ ...m, functionName: 'oracleRequestKey' }), ctx.publicClient.getBlock(),
  ]);
  const request = await ctx.publicClient.readContract({ address: oracle, abi: ORACLE, functionName: 'getRequest', args: [key] }) as
    { state: number; bond: bigint; proposedAt: bigint; liveness: bigint; proposedPrice: bigint };
  if (Number(request.state) !== PROPOSED) throw new PlainError('This result was already disputed or finalized. Reload the page.');
  if (request.proposedPrice !== seenPrice) throw new PlainError('The proposed result has changed, so nothing was sent. Reload the page.');
  return { oracle, key, bond: request.bond, windowOpen: block.timestamp < request.proposedAt + request.liveness };
}

/** Disputes a proposed result. Approves exactly the bond, and only to the oracle of this market. */
export async function sendDispute(ctx: TradeContext, seenPrice: bigint, onStep?: (step: TradeStep) => void) {
  onStep?.('checking');
  const { oracle, key, bond, windowOpen } = await proposal(ctx, seenPrice);
  if (!windowOpen) throw new PlainError('The time to dispute this result is over.');
  const bondToken = await ctx.publicClient.readContract({ address: oracle, abi: ORACLE, functionName: 'bondToken' }) as Address;
  if (bondToken.toLowerCase() !== ARC_USDC_ADDRESS.toLowerCase()) throw new PlainError('The bond of this market is not in USDC, so nothing was sent.');
  const balance = await ctx.publicClient.readContract({ address: ARC_USDC_ADDRESS, abi: erc20Abi, functionName: 'balanceOf', args: [ctx.account] });
  if (balance < bond) throw new PlainError(`You need ${Number(bond) / 1e6} USDC for the bond.`);
  await approveExact(ctx, ARC_USDC_ADDRESS, oracle, bond, onStep);
  onStep?.('confirming');
  const { hash, logs } = await sendCall(ctx, { address: oracle, abi: ORACLE, functionName: 'disputeOutcome', args: [key] }, () => onStep?.('waiting'));
  eventOf(logs, oracle, ORACLE, 'OutcomeDisputed');
  return { hash, bond };
}

/** Makes an undisputed result final once its dispute window is over. Anyone may do this. */
export async function sendFinalize(ctx: TradeContext, seenPrice: bigint, onStep?: (step: TradeStep) => void) {
  onStep?.('checking');
  const { oracle, windowOpen } = await proposal(ctx, seenPrice);
  if (windowOpen) throw new PlainError('This result can still be disputed, so it cannot be finalized yet.');
  onStep?.('confirming');
  const { hash, logs } = await sendCall(ctx, { address: ctx.market, abi: MARKET_SETTLEMENT_ABI as Abi, functionName: 'settleResolution', args: [] }, () => onStep?.('waiting'));
  eventOf(logs, oracle, ORACLE, 'RequestSettled');
  return { hash };
}
