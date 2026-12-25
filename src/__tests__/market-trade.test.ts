import { readFileSync } from 'node:fs';
import { encodeAbiParameters, encodeEventTopics, parseSignature, type Address, type Hex } from 'viem';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ARCSIGNAL_MARKET_V2_1_ABI, ARCSIGNAL_ROUTER_V2_1_ABI } from '@/lib/contracts-v2_1';
import { PROBEX_SETTLEMENT_ORACLE_V3_ABI } from '@/lib/contracts-v3-abis';
import { assertOwnPool, ORACLE, sendBuy, sendDispute, sendFinalize, sendMarketClaim, sendMerge, sendSell, type TradeContext } from '@/lib/market-trade';
import { tradeReview, v3MarketState } from '@/lib/market-trade-ui';
import { MIN_TRADE_USDC } from '@/lib/trade-limits';
import { ARC_USDC_ADDRESS } from '@/lib/v2_1-trade';
import { friendlyError } from '@/lib/v2-trade-ui';
import { tradeButtonState } from '@/lib/account/quote';

const U = 1_000_000n;
const at = (n: number) => `0x${String(n).padStart(40, '0')}` as Address;
const [FACTORY, ROUTER, MARKET, AMM, YES, NO, ME] = [1, 2, 3, 4, 5, 6, 7].map(at);
const SIGNATURE = `0x${'11'.repeat(32)}${'22'.repeat(32)}1b` as Hex;
const NOW = 1_800_000_000n;

type Chain = Record<string, unknown>;
let chain: Chain; let sent: { address: Address; functionName: string; args: readonly unknown[]; chain: { id: number } }[]; let simulated: string[];
let limits: { blocked: boolean; spent: bigint };
let walletChain: number; let signature: Hex; let signTypedData: ReturnType<typeof vi.fn>;

const event = (address: Address, eventName: 'Bought' | 'Sold' | 'WinningsRedeemed' | 'VoidRedemption') => {
  if (eventName === 'Bought') return { address, topics: encodeEventTopics({ abi: ARCSIGNAL_ROUTER_V2_1_ABI, eventName, args: { market: MARKET, payer: ME, recipient: ME } }), data: encodeAbiParameters([{ type: 'bool' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }], [true, U, U, 1_900_000n]) };
  if (eventName === 'Sold') return { address, topics: encodeEventTopics({ abi: ARCSIGNAL_ROUTER_V2_1_ABI, eventName, args: { market: MARKET, seller: ME, recipient: ME } }), data: encodeAbiParameters([{ type: 'bool' }, { type: 'uint256' }, { type: 'uint256' }], [true, U, 480_000n]) };
  const id = `0x${'aa'.repeat(32)}` as Hex;
  if (eventName === 'WinningsRedeemed') return { address, topics: encodeEventTopics({ abi: ARCSIGNAL_MARKET_V2_1_ABI, eventName, args: { marketId: id, account: ME } as never }), data: encodeAbiParameters([{ type: 'uint8' }, { type: 'uint256' }], [1, U]) };
  return { address, topics: encodeEventTopics({ abi: ARCSIGNAL_MARKET_V2_1_ABI, eventName, args: { marketId: id, account: ME } as never }), data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }], [U, 0n, U / 2n]) };
};

const ctx = (over: Partial<TradeContext['trade']> = {}): TradeContext => ({
  trade: { chain: { id: 5042, name: 'Arc' } as never, factory: FACTORY, router: ROUTER, live: true, ...over }, market: MARKET, account: ME,
  publicClient: {
    readContract: async ({ address, functionName, args }: { address: Address; functionName: string; args?: readonly unknown[] }) => {
      const value = chain[`${address}.${functionName}`] ?? chain[functionName];
      if (value === undefined) throw new Error(`no ${functionName}`);
      return typeof value === 'function' ? (value as (a?: readonly unknown[]) => unknown)(args) : value;
    },
    getBlock: async () => ({ timestamp: NOW }), getCode: async () => chain.code,
    simulateContract: async (request: { functionName: string }) => { simulated.push(request.functionName); if (chain.reverts === request.functionName) throw new Error('reverted: ExposureLimitExceeded()'); return { request }; },
    waitForTransactionReceipt: async () => { if (chain.lost) throw new Error('Timed out'); return { status: chain.receipt ?? 'success', logs: chain.logs ?? [] }; },
  } as never,
  walletClient: {
    getChainId: async () => walletChain, signTypedData,
    writeContract: async (request: never) => { sent.push(request); return `0x${'ab'.repeat(32)}`; },
  } as never,
});

beforeEach(() => {
  limits = { blocked: false, spent: 0n };
  sent = []; simulated = []; walletChain = 5042; signature = SIGNATURE; signTypedData = vi.fn(async () => signature);
  chain = {
    isRegisteredMarket: true, tradingOpen: true, marketState: 0, outcome: 0, yesToken: YES, noToken: NO, amm: AMM, reserves: [25n * U, 25n * U],
    [`${MARKET}.protocolFeeBps`]: 50, [`${AMM}.protocolFeeBps`]: 0, lpFeeBps: 100, balanceOf: 10n * U, allowance: 0n, quoteBuy: [995_024n, 1_900_000n], code: undefined, logs: [event(ROUTER, 'Bought')],
  };
});

const buy = (c = ctx(), over = {}) => sendBuy(c, { buyYes: true, usdcIn: U, minTokensOut: 1_852_500n, check: async () => limits, ...over });

describe('a trade below, at and above the minimum', () => {
  it('the minimum is exactly 1 USDC, set in one place', () => {
    expect(MIN_TRADE_USDC).toBe(U);
    const state = (amount: bigint) => tradeButtonState({ status: 'signed-in', balance: 5n * U, amount, tradingOpen: true, side: 'YES' });
    expect(state(U).enabled).toBe(true); expect(state(U - 1n)).toEqual({ enabled: false, label: 'Minimum is 1 USDC' });
    for (const file of ['components/markets/ExternalV2PositionModal.tsx', 'components/markets/MarketTradeSheet.tsx', 'lib/account/quote.ts']) {
      expect(readFileSync(`src/${file}`, 'utf8'), file).toMatch(/import \{[^}]*MIN_TRADE_USDC[^}]*\} from '(@\/lib|\.)\/trade-limits'/);
    }
  });
  it('1 USDC goes through with one signature and one transaction', async () => {
    expect(await buy()).toMatchObject({ tokensOut: 1_900_000n });
    expect(sent.map((s) => s.functionName)).toEqual(['buyWithAuthorization']);
    expect(sent[0]).toMatchObject({ address: ROUTER, chain: { id: 5042 } });
    const [market, yes, usdcIn, min, deadline, recipient, auth] = sent[0].args as [Address, boolean, bigint, bigint, bigint, Address, { v: number; r: Hex; s: Hex; validBefore: bigint }];
    expect([market, yes, usdcIn, min, deadline, recipient]).toEqual([MARKET, true, U, 1_852_500n, NOW + 600n, ME]);
    expect(auth).toMatchObject({ validBefore: NOW + 600n, r: parseSignature(SIGNATURE).r, v: 27 });
    const typed = signTypedData.mock.calls[0][0];
    expect(typed).toMatchObject({ domain: { name: 'USDC', version: '2', chainId: 5042 }, message: { from: ME, to: ROUTER, value: U } });
  });
  it('less than 1 USDC is refused before anything is read or sent', async () => {
    await expect(buy(ctx(), { usdcIn: U - 1n })).rejects.toThrow('The minimum is 1 USDC.');
    expect(signTypedData).not.toHaveBeenCalled(); expect(sent).toEqual([]);
  });
});

describe('nothing reaches the wallet when', () => {
  const cases: [string, () => Promise<unknown>, RegExp][] = [
    ['mainnet is still in prelaunch', () => buy(ctx({ live: false })), /not open on this site yet/],
    ['the contracts are not configured', () => buy(ctx({ router: null })), /not set up yet/],
    ['the wallet is on another network', () => { walletChain = 5042002; return buy(); }, /Switch it to Arc/],
    ['the factory does not know the market', () => { chain.isRegisteredMarket = false; return buy(); }, /not a Probex market/],
    ['trading has closed or is paused', () => { chain.tradingOpen = false; return buy(); }, /closed or paused/],
    ['the wallet has too little USDC', () => { chain.balanceOf = U - 1n; return buy(); }, /Insufficient USDC/],
    ['the price moved past what the user agreed to', () => { chain.quoteBuy = [995_024n, 1_852_499n]; return buy(); }, /price moved/],
    ['a sale is for more than the wallet holds', () => sendSell(ctx(), { sellYes: true, tokensIn: 11n * U, minUsdcOut: 1n }), /do not hold/],
    ['a sale would pay less than the user agreed to', () => sendSell(ctx(), { sellYes: true, tokensIn: U, minUsdcOut: U }), /price moved/],
    ['there is nothing to claim yet', () => sendMarketClaim(ctx()), /nothing to claim/],
    ['a market with a result is asked to merge', () => { chain.marketState = 2; return sendMerge(ctx()); }, /claimed instead/],
  ];
  it.each(cases)('%s', async (_name, run, message) => { await expect(run()).rejects.toThrow(message); expect(signTypedData).not.toHaveBeenCalled(); expect(sent).toEqual([]); });
  it('the contract would refuse it (a limit is reached)', async () => { chain.reverts = 'buyWithAuthorization'; await expect(buy()).rejects.toThrow(/ExposureLimitExceeded/); expect(sent).toEqual([]); });
});

describe('launch limits stop a buy before the wallet opens', () => {
  const rich = () => { chain.balanceOf = 1_000n * U; };
  const refused = async (run: Promise<unknown>, message: RegExp) => { await expect(run).rejects.toThrow(message); expect(signTypedData).not.toHaveBeenCalled(); expect(sent).toEqual([]); };
  it('100 USDC goes through, and one unit more does not', async () => {
    rich(); await buy(ctx(), { usdcIn: 100n * U }); expect(sent).toHaveLength(1);
    sent = []; signTypedData.mockClear();
    await refused(buy(ctx(), { usdcIn: 100n * U + 1n }), /up to 100 USDC at a time/);
  });
  it('the buy that reaches exactly 500 USDC goes through, and one unit more does not', async () => {
    rich(); limits.spent = 400n * U; await buy(ctx(), { usdcIn: 100n * U }); expect(sent).toHaveLength(1);
    sent = []; signTypedData.mockClear(); limits.spent += 1n;
    await refused(buy(ctx(), { usdcIn: 100n * U }), /still buy for 99\.99 USDC/);
  });
  it('a blocked country cannot buy', () => { limits.blocked = true; return refused(buy(), /not available in your country/); });
  it('no answer means no buy', () => refused(buy(ctx(), { check: async () => { throw new Error('503'); } }), /could not be checked, so nothing was sent/));
  it('a sale, a merge and a claim never ask', async () => {
    // Their functions take no check at all, so a limit, a blocked country or a failing server cannot stop them.
    chain.logs = [event(ROUTER, 'Sold')]; await sendSell(ctx(), { sellYes: true, tokensIn: U, minUsdcOut: 460_000n });
    await sendMerge(ctx());
    Object.assign(chain, { marketState: 2, outcome: 1, logs: [event(MARKET, 'WinningsRedeemed')] }); await sendMarketClaim(ctx());
    expect(sent.map((s) => s.functionName)).toEqual(['approve', 'sell', 'redeemPairs', 'redeemWinning']);
  });
});

describe('approvals are for the exact amount', () => {
  it.each([['a contract wallet', () => { chain.code = '0xef0100'; }, 0], ['a wallet whose signature is not a plain one', () => { signature = `0x${'11'.repeat(200)}`; }, 1]] as const)('%s approves 1 USDC and buys', async (_name, set, signatures) => {
    set(); await buy();
    expect(signTypedData).toHaveBeenCalledTimes(signatures);
    expect(sent.map((s) => [s.functionName, s.args])).toEqual([['approve', [ROUTER, U]], ['buy', [MARKET, true, U, 1_852_500n, NOW + 600n, ME]]]);
  });
  it('a sale approves only the tokens sold, and nothing when they are approved already', async () => {
    chain.logs = [event(ROUTER, 'Sold')];
    expect(await sendSell(ctx(), { sellYes: true, tokensIn: U, minUsdcOut: 460_000n })).toMatchObject({ usdcOut: 480_000n });
    expect(sent[0]).toMatchObject({ address: YES, functionName: 'approve', args: [ROUTER, U] });
    expect(sent[1]).toMatchObject({ address: ROUTER, functionName: 'sell' });
    sent = []; chain.allowance = U;
    await sendSell(ctx(), { sellYes: true, tokensIn: U, minUsdcOut: 460_000n });
    expect(sent.map((s) => s.functionName)).toEqual(['sell']);
  });
});

describe('claims come from the chain, not from the index', () => {
  it('claims every winning token', async () => {
    Object.assign(chain, { marketState: 2, outcome: 1, tradingOpen: false, logs: [event(MARKET, 'WinningsRedeemed')] });
    await sendMarketClaim(ctx());
    expect(sent.map((s) => [s.functionName, s.args])).toEqual([['redeemWinning', [10n * U, ME]]]);
  });
  it('a cancelled market pays half a USDC for each token', async () => {
    Object.assign(chain, { marketState: 3, outcome: 3, tradingOpen: false, logs: [event(MARKET, 'VoidRedemption')] });
    expect(await sendMarketClaim(ctx())).toMatchObject({ usdcOut: 10n * U });
    expect(sent.map((s) => [s.functionName, s.args])).toEqual([['redeemVoided', [10n * U, 10n * U, ME]]]);
  });
  it('a result that cannot be read back is not reported as done', async () => {
    Object.assign(chain, { marketState: 2, outcome: 1, logs: [event(ROUTER, 'WinningsRedeemed')] });
    await expect(sendMarketClaim(ctx())).rejects.toThrow(/could not be read/);
  });
});

describe('the review before the wallet opens', () => {
  const base = { token: 'YES', amount: U, out: 1_879_999n, min: 1_832_999n, unit: 'USDC', network: 'Arc', testnet: false } as const;
  it('says what is paid, what can be won and lost, the network and the fee, and never rounds a promise up', () => {
    const { rows, note, button } = tradeReview({ ...base, action: 'buy' });
    expect(Object.fromEntries(rows)).toMatchObject({ 'You pay': '1 USDC', 'You get at least': '1.83 YES', 'If YES loses': '0 USDC', Network: 'Arc' });
    expect(note).toContain('real money'); expect(note).toContain('0.50 USDC'); expect(button).toBe('Buy YES for 1 USDC');
  });
  it('calls testnet money test USDC', () => { expect(tradeReview({ ...base, action: 'buy', testnet: true, unit: 'test USDC' }).note).toContain('test USDC'); });
});

describe('adding seed', () => {
  it('goes only to a market the factory knows, and only to that market\'s own pool', async () => {
    await expect(assertOwnPool(ctx(), AMM)).resolves.toBeUndefined();
    await expect(assertOwnPool(ctx(), ROUTER)).rejects.toThrow(/does not belong to this market/);
    chain.isRegisteredMarket = false;
    await expect(assertOwnPool(ctx(), AMM)).rejects.toThrow(/not a Probex market/);
  });
});

describe('a transaction that was sent but not seen to finish', () => {
  it('says it was sent, so nobody pays twice', async () => {
    chain.lost = true;
    await expect(buy()).rejects.toThrow(/was sent.*Check your wallet activity before you try again/);
    expect(sent).toHaveLength(1);
    expect(friendlyError(await buy().catch((e) => e))).toMatch(/was sent/);
  });
  it('says nothing changed when Arc rejected it', async () => {
    chain.receipt = 'reverted';
    await expect(buy()).rejects.toThrow(/failed on Arc, so nothing changed/);
  });
});

describe('the market state the page shows', () => {
  it('reads open, closed, a result and a cancelled market, and says nothing until all of it is read', () => {
    expect(v3MarketState([0, 0, true])).toEqual({ settled: false, closed: false, trading: true, outcome: 0 });
    expect(v3MarketState([1, 0, false])).toEqual({ settled: false, closed: true, trading: false, outcome: 0 });
    expect(v3MarketState([2, 1, false])).toMatchObject({ settled: true, outcome: 1 });
    expect(v3MarketState([2, 2, false])).toMatchObject({ settled: true, outcome: 2 });
    expect(v3MarketState([3, 3, false])).toMatchObject({ settled: true, outcome: 0 });
    expect(v3MarketState([2, undefined, false])).toBeNull(); expect(v3MarketState(undefined)).toBeNull();
  });
});

describe('disputing and finalizing a result', () => {
  const ORACLE_AT = at(9);
  const BOND = 50n * U;
  const KEY = `0x${'cd'.repeat(32)}` as Hex;
  const log = (eventName: 'OutcomeDisputed' | 'RequestSettled') => ({
    address: ORACLE_AT, topics: encodeEventTopics({ abi: PROBEX_SETTLEMENT_ORACLE_V3_ABI, eventName, args: (eventName === 'OutcomeDisputed' ? { requestKey: KEY, disputer: ME } : { requestKey: KEY, market: MARKET }) as never }),
    data: encodeAbiParameters([{ type: eventName === 'OutcomeDisputed' ? 'uint128' : 'int256' }], [BOND]),
  });
  const request = (over = {}) => ({ state: 2, bond: BOND, proposedAt: NOW - 3_600n, liveness: 7_200n, proposedPrice: U, ...over });
  beforeEach(() => Object.assign(chain, {
    marketState: 1, tradingOpen: false, oracleAdapter: ORACLE_AT, oracleRequestKey: KEY, getRequest: request(), bondToken: ARC_USDC_ADDRESS, balanceOf: BOND, logs: [log('OutcomeDisputed')],
  }));

  it('approves exactly the bond to the oracle of this market, then disputes', async () => {
    expect(await sendDispute(ctx(), U)).toMatchObject({ bond: BOND });
    expect(sent.map((s) => [s.address, s.functionName, s.args])).toEqual([[ARC_USDC_ADDRESS, 'approve', [ORACLE_AT, BOND]], [ORACLE_AT, 'disputeOutcome', [KEY]]]);
  });
  it('finalizes on the market itself once the window is over', async () => {
    chain.getRequest = request({ proposedAt: NOW - 7_200n });
    chain.logs = [log('RequestSettled')];
    await sendFinalize(ctx(), U);
    expect(sent.map((s) => [s.address, s.functionName])).toEqual([[MARKET, 'settleResolution']]);
  });
  it.each<[string, () => Promise<unknown>, RegExp]>([
    ['mainnet is still in prelaunch', () => sendDispute(ctx({ live: false }), U), /not open on this site yet/],
    ['the factory does not know the market', () => { chain.isRegisteredMarket = false; return sendDispute(ctx(), U); }, /not a Probex market/],
    ['the result is not the one on the page', () => sendDispute(ctx(), 0n), /has changed/],
    ['somebody disputed it first', () => { chain.getRequest = request({ state: 3 }); return sendDispute(ctx(), U); }, /already disputed or finalized/],
    ['the time to dispute is over', () => { chain.getRequest = request({ proposedAt: NOW - 7_200n }); return sendDispute(ctx(), U); }, /time to dispute this result is over/],
    ['the wallet cannot pay the bond', () => { chain.balanceOf = BOND - 1n; return sendDispute(ctx(), U); }, /need 50 USDC for the bond/],
    ['the bond is not in USDC', () => { chain.bondToken = at(8); return sendDispute(ctx(), U); }, /not in USDC/],
    ['it can still be disputed', () => sendFinalize(ctx(), U), /cannot be finalized yet/],
  ])('sends nothing when %s', async (_, run, message) => {
    await expect(run()).rejects.toThrow(message);
    expect(sent).toEqual([]);
  });
  it('the events it waits for are the ones the V3 oracle sends', () => {
    for (const eventName of ['OutcomeDisputed', 'RequestSettled'] as const) {
      expect(encodeEventTopics({ abi: ORACLE, eventName } as never)[0]).toBe(encodeEventTopics({ abi: PROBEX_SETTLEMENT_ORACLE_V3_ABI, eventName } as never)[0]);
    }
  });
});
