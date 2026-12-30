import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseError, ContractFunctionRevertedError, encodeErrorResult, UserRejectedRequestError, zeroAddress, type Hex } from 'viem';
import {
  actions, arbiterFrom, checkAgain, CONSOLE_ABI, findMarkets, findWallets, groupMarkets, keepWords, keptWords, lastCall, missingUsdc, nextPart, prepare, readArc, rolesOf, send, stageOf, waitingWallets, type ArcMarket, type Stage,
} from '@/lib/exchange/console';
import { readMarket } from '@/lib/exchange/types';
import { marketJson } from './fixtures/exchange';

const noWait = async () => {};
const HOUR = 3_600; const DAY = 24 * HOUR;
const words = readMarket(marketJson()); const ID = words.id;
const ME = `0x${'a1'.repeat(20)}` as const; const ANN = `0x${'b1'.repeat(20)}` as const; const BEN = `0x${'b2'.repeat(20)}` as const;
const EXCHANGE = `0x${'e5'.repeat(20)}` as const; const USDC = `0x36${'0'.repeat(38)}` as const;

/** The contract in memory: enough of it to see that a second transaction is refused or changes nothing. */
const arc = {
  now: words.closeTime, block: 100n, market: {} as Record<string, unknown>, other: null as object | null, paused: false, marketPaused: false, roles: ['PROPOSER'] as string[], limits: [100n, 500n, 1000n] as readonly bigint[],
  unpaid: 0n, arbiterFrom: 0n, fees: 7n, positions: {} as Record<string, readonly [bigint, bigint]>, code: '0x6001' as Hex | undefined, chain: 31337, walletChain: 31337, refuse: null as string | null, offline: false,
};
const state = (over: object = {}) => ({ closeTime: words.closeTime, cancelTime: words.cancelTime, disputeWindow: words.disputeWindow, proposedAt: 0, bondHeldAt: 0, status: 1, outcome: 0, locked: 10_000_000n, bond: words.bond, disputer: zeroAddress, ...over });
const ROLE_NAMES = ['OPERATOR', 'PROPOSER', 'ARBITER', 'PAUSER', 'ADMIN'];
const view = async ({ functionName, args = [] }: { functionName: string; args?: readonly unknown[] }) => {
  if (arc.offline) throw new Error('no connection');
  switch (functionName) {
    case 'market': return args[0] === ID ? arc.market : arc.other ? arc.other : state({ closeTime: 0, cancelTime: 0, disputeWindow: 0, status: 0, locked: 0n, bond: 0n });
    case 'marketPaused': return arc.marketPaused;
    case 'paused': return arc.paused;
    case 'limits': return arc.limits;
    case 'pendingLimits': return [0n, 0n, 0n];
    case 'pendingLimitsAt': case 'pendingTreasuryAt': return 0n;
    case 'pendingTreasury': return zeroAddress;
    case 'treasury': return BEN;
    case 'totalLocked': return 10_000_000n;
    case 'totalBonds': case 'totalUnpaid': return 0n;
    case 'feesOwed': return arc.fees;
    case 'unpaid': return arc.unpaid;
    case 'arbiterFrom': return arc.arbiterFrom;
    case 'balanceOf': return 10_000_007n;
    case 'positions': return arc.positions[args[1] as string] ?? [0n, 0n];
    case 'hasRole': return args[1] === ME && arc.roles.includes(ROLE_NAMES[roleIndex.indexOf(args[0] as string)]);
    default: throw new Error(`not in the test: ${functionName}`);
  }
};
const roleIndex: string[] = [];
const write = vi.fn(); const receipt = vi.fn(); const found = vi.fn(); const simulate = vi.fn(); const events = vi.fn();
const publicClient = {
  getBlock: async () => { if (arc.offline) throw new Error('no connection'); return { timestamp: BigInt(arc.now), number: arc.block }; }, getBlockNumber: async () => arc.block,
  getChainId: async () => arc.chain, getCode: async () => { if (arc.offline) throw new Error('x'); return arc.code; }, readContract: view,
  multicall: ({ contracts }: { contracts: Parameters<typeof view>[0][] }) => Promise.all(contracts.map(view)),
  simulateContract: simulate, waitForTransactionReceipt: receipt, getTransactionReceipt: found, getContractEvents: events,
};
const clients = { chain: { id: 31337, name: 'Arc' }, exchange: EXCHANGE, usdc: USDC, account: ME, publicClient, walletClient: { writeContract: write, getChainId: async () => arc.walletChain } } as unknown as Parameters<typeof prepare>[0];
const revert = (errorName: string, args: unknown[] = []) => {
  const data = encodeErrorResult({ abi: CONSOLE_ABI, errorName, args } as never);
  return new BaseError('failed', { cause: new ContractFunctionRevertedError({ abi: CONSOLE_ABI, data, functionName: 'x' }) as unknown as Error });
};

beforeEach(async () => {
  Object.assign(arc, { block: 100n, other: null, unpaid: 0n, now: words.closeTime, market: state(), paused: false, marketPaused: false, roles: ['PROPOSER'], limits: [100n, 500n, 1000n], fees: 7n, positions: {}, code: '0x6001', chain: 31337, walletChain: 31337, offline: false });
  for (const f of [write, receipt, found, simulate, events]) f.mockReset();
  roleIndex.splice(0, 5, ...(await import('@/lib/exchange/console')).ROLE_IDS);
  simulate.mockResolvedValue({}); receipt.mockResolvedValue({ status: 'success' });
  // What the wallet sends is done at once.
  write.mockImplementation(async ({ functionName, args }: { functionName: string; args: never[] }) => {
    if (functionName === 'propose') Object.assign(arc.market, { status: 2, outcome: args[1], proposedAt: arc.now });
    if (functionName === 'setPaused') arc.paused = args[0];
    return '0xabc';
  });
});

describe('what a market needs', () => {
  const m = (over: Partial<ArcMarket> = {}): ArcMarket => ({ closeTime: words.closeTime, cancelTime: words.cancelTime, disputeWindow: words.disputeWindow, proposedAt: 0, bondHeldAt: 0, status: 'open', outcome: null, locked: 1n, bond: words.bond, disputer: zeroAddress, paused: false, ...over });
  const none = m({ status: 'none', closeTime: 0, cancelTime: 0, disputeWindow: 0, locked: 0n });
  const last = words.cancelTime - words.disputeWindow - 2 * DAY;
  const proposedAt = words.closeTime + HOUR;
  it.each<[string, ArcMarket, number, Stage]>([
    ['never matched, still open', none, words.tradingEnds - 1, 'trading'],
    ['never matched, ended', none, words.tradingEnds, 'unused'],
    ['never matched, long after', none, words.cancelTime + DAY, 'unused'],
    ['open', m(), words.closeTime - 1, words.tradingEnds < words.closeTime ? 'closing' : 'trading'],
    ['closed', m(), words.closeTime, 'propose'],
    ['the last second for a result', m(), last, 'propose'],
    ['one second later', m(), last + 1, 'late'],
    ['the last moment', m(), words.cancelTime, 'expired'],
    ['proposed', m({ status: 'proposed', proposedAt, outcome: 'yes' }), proposedAt + words.disputeWindow - 1, 'window'],
    ['nobody disputed', m({ status: 'proposed', proposedAt, outcome: 'yes' }), proposedAt + words.disputeWindow, 'finalize'],
    ['a proposal can never be cancelled away', m({ status: 'proposed', proposedAt, outcome: 'yes' }), words.cancelTime + DAY, 'finalize'],
    ['disputed at once, the window still runs', m({ status: 'disputed', proposedAt, outcome: 'yes' }), proposedAt + words.disputeWindow - 1, 'early'],
    ['disputed, and the window is over', m({ status: 'disputed', proposedAt, outcome: 'yes' }), proposedAt + words.disputeWindow, 'disputed'],
    ['disputed', m({ status: 'disputed', proposedAt, outcome: 'yes' }), words.cancelTime - 1, 'disputed'],
    ['nobody ruled', m({ status: 'disputed', proposedAt, outcome: 'yes' }), words.cancelTime, 'expired'],
    ['final and not paid', m({ status: 'final', outcome: 'yes' }), 0, 'pay'],
    ['paid, but a bond is still kept', m({ status: 'final', outcome: 'cancelled', locked: 0n, bondHeldAt: 1 }), 0, 'bond'],
    ['all paid', m({ status: 'final', outcome: 'yes', locked: 0n }), 0, 'done'],
  ])('%s', (_, market, now, stage) => { expect(stageOf(words, market, now)).toBe(stage); });

  it('is known without the words too, from what the contract keeps', () => {
    expect(stageOf(null, m(), words.closeTime)).toBe('propose');
    expect(stageOf(null, none, words.closeTime)).toBe('unknown');
    expect(lastCall(m())).toBe(last);
  });

  it('does not call for a ruling before one is possible', () => {
    const row = (stage: Stage) => ({ id: ID, words: null, market: m({ status: 'disputed', proposedAt, outcome: 'yes' }), stage });
    expect(groupMarkets([row('early')]).map((g) => g.title)).toEqual(['Waiting, nothing to do yet']);
    expect(groupMarkets([row('disputed')]).map((g) => g.title)).toEqual(['Needs you now']);
  });

  it('puts the nearest deadline first, and never lists an unused market among the work', () => {
    const at = (n: number) => `0x${String(n).repeat(64)}` as Hex;
    const row = (n: number, stage: Stage, over: Partial<ArcMarket> = {}) => ({ id: at(n), words: null, market: m(over), stage });
    const groups = groupMarkets([row(1, 'unused'), row(2, 'finalize'), row(3, 'propose', { cancelTime: words.cancelTime + DAY }), row(4, 'propose'), row(5, 'trading'), row(6, 'done')]);
    expect(groups.map((g) => [g.title, g.rows.map((r) => r.id[2])])).toEqual([
      ['Needs you now', ['4', '3', '2']], ['Open', ['5']], ['Nothing to do: ended without a trade', ['1']], ['Finished', ['6']],
    ]);
  });
});

describe('reading Arc', () => {
  it('takes everything from one block, with the limits and what the contract owes', async () => {
    arc.market = state({ status: 2, outcome: 2, proposedAt: 5 }); arc.marketPaused = true;
    const s = await readArc(clients, [ID]);
    expect(s).toMatchObject({ now: arc.now, block: 100n, paused: false, limits: { order: 100n, market: 500n, total: 1000n }, raise: null, newTreasury: null, treasury: BEN, money: { held: 10_000_007n, owed: 10_000_007n, fees: 7n } });
    expect(s.markets.get(ID)).toMatchObject({ status: 'proposed', outcome: 'no', proposedAt: 5, paused: true });
  });
  it('knows from when an arbiter may rule', async () => {
    arc.arbiterFrom = 1_800_100_000n; expect(await arbiterFrom(clients, ME)).toBe(1_800_100_000);
    arc.arbiterFrom = 0n; expect(await arbiterFrom(clients, ME)).toBe(0);
  });
  it('knows the roles of a wallet from the contract', async () => {
    expect(await rolesOf(clients, ME)).toEqual(['PROPOSER']);
    expect(await rolesOf(clients, ANN)).toEqual([]);
  });
});

describe('sending', () => {
  const propose = () => actions.propose(ID, words, 'no', words.disputeWindow);
  it('names the question, the source and the result in words, and sends once', async () => {
    const a = propose();
    const said = a.summary.map((l) => l.join(': ')).join('\n');
    expect(said).toContain(words.question); expect(said).toContain(words.sourceUrl); expect(said).toMatch(/Result: NO\. Every NO token pays 1 USDC and every YES token pays nothing\./);
    await prepare(clients, a);
    expect(write).not.toHaveBeenCalled();
    expect(await send(clients, a)).toMatchObject({ state: 'done', hash: '0xabc' });
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][0]).toMatchObject({ address: EXCHANGE, functionName: 'propose', args: [ID, 2], account: ME });
  });
  it('says loudly when the question is not known here', () => {
    expect(actions.propose(ID, null, 'yes', DAY).warning).toMatch(/question of this market is not known/);
    expect(propose().warning).toBeUndefined();
  });
  it('asks the wallet for nothing when a check fails', async () => {
    const no = async (text: RegExp) => { await expect(prepare(clients, propose())).rejects.toThrow(text); await expect(send(clients, propose())).rejects.toThrow(text); };
    arc.roles = ['PAUSER']; await no(/needs the PROPOSER role.*does not have it/s);
    arc.roles = ['PROPOSER']; arc.walletChain = 1; await no(/Switch your wallet to Arc/);
    arc.walletChain = 31337; arc.chain = 5042; await no(/another network/);
    arc.chain = 31337; arc.code = undefined; await no(/no exchange at its address/);
    arc.code = '0x6001'; arc.offline = true; await no(/Arc does not answer/);
    arc.offline = false; simulate.mockRejectedValue(revert('TooLate')); await no(/too late/i);
    simulate.mockRejectedValue(new Error('timeout')); await no(/Arc does not answer/);
    simulate.mockResolvedValue({}); arc.market = state({ status: 2, outcome: 1 }); await no(/already done on Arc/);
    await expect(prepare({ ...clients, exchange: null }, propose())).rejects.toThrow(/not open yet/);
    expect(write).not.toHaveBeenCalled();
  });
  it('never calls something failed that is only not known', async () => {
    receipt.mockRejectedValueOnce(new Error('timeout'));
    const r = await send(clients, propose());
    expect(r).toMatchObject({ state: 'unknown', hash: '0xabc' }); expect(r.text).toMatch(/not known yet/); expect(r.text).not.toMatch(/fail/i);
    // A wallet that answers with something else than a refusal may have sent it.
    arc.market = state(); write.mockRejectedValueOnce(new Error('socket closed'));
    expect(await send(clients, propose())).toMatchObject({ state: 'unknown', hash: null });
    write.mockRejectedValueOnce(new UserRejectedRequestError(new Error('no')));
    await expect(send(clients, propose())).rejects.toThrow(/did not confirm.*nothing changed/);
  });
  it('says that something else was sent, when the wallet cancelled or replaced it', async () => {
    const instead = (reason: string) => { arc.market = state(); write.mockResolvedValueOnce('0xabc'); receipt.mockImplementationOnce(async ({ onReplaced }) => { onReplaced?.({ reason }); return { status: 'success', transactionHash: '0xdef' }; }); };
    for (const reason of ['cancelled', 'replaced']) {
      instead(reason); const r = await send(clients, propose());
      expect(r).toMatchObject({ state: 'failed' }); expect(r.text).toBe('Your wallet sent something else in its place, so this did not happen.');
    }
    instead('repriced'); expect(await send(clients, propose())).toMatchObject({ state: 'done', hash: '0xdef' });
  });
  it('looks again before a second try', async () => {
    found.mockRejectedValue(new Error('not found'));
    expect(await checkAgain(clients, propose(), '0xabc')).toMatchObject({ state: 'unknown' });
    arc.market = state({ status: 2, outcome: 2 });
    expect(await checkAgain(clients, propose(), null)).toMatchObject({ state: 'done' });
    arc.market = state(); found.mockResolvedValue({ status: 'reverted' });
    expect(await checkAgain(clients, propose(), '0xabc')).toMatchObject({ state: 'failed' });
    arc.offline = true; found.mockRejectedValue(new Error('x'));
    await expect(checkAgain(clients, propose(), '0xabc')).rejects.toThrow(/Arc does not answer/);
  });
  it('pauses and resumes, and passes over what is already so', async () => {
    arc.roles = ['PAUSER'];
    expect(await send(clients, actions.pause(true))).toMatchObject({ state: 'done' });
    await expect(send(clients, actions.pause(true))).rejects.toThrow(/already done/);
    expect(write).toHaveBeenCalledTimes(1);
  });
  it('sends USDC that was kept for a wallet, only when there is some', async () => {
    const again = () => actions.sendUnpaid(ANN, 2_000_000n);
    arc.unpaid = 0n; await expect(prepare(clients, again())).rejects.toThrow(/already done/);
    arc.unpaid = 2_000_000n; await prepare(clients, again());
    expect(again()).toMatchObject({ role: null, functionName: 'sendUnpaid', args: [ANN] });
    simulate.mockRejectedValueOnce(revert('NothingToDo')); await expect(prepare(clients, again())).rejects.toThrow(/nothing to do/i);
    simulate.mockRejectedValueOnce(new BaseError('failed', { cause: new ContractFunctionRevertedError({ abi: CONSOLE_ABI, functionName: 'x', message: 'blocked' }) as unknown as Error }));
    await expect(prepare(clients, again())).rejects.toThrow('USDC still refuses payments to this wallet. The exchange goes on keeping the amount for it. Nothing was sent.');
  });
  it('needs no role for what anyone can do', () => {
    for (const a of [actions.finalize(ID, words, 'yes'), actions.cancelExpired(ID, words), actions.sendFees(1n, BEN), actions.payOut(ID, [ANN], 1n)]) expect(a.role).toBeNull();
    expect(actions.cancelExpired(ID, words).summary.flat().join(' ')).toContain('0.50 USDC');
    expect(actions.rule(ID, words, 'yes', 'no').role).toBe('ARBITER');
    expect(actions.lowerLimits({ order: 1n, market: 2n, total: 3n }, { order: 1n, market: 2n, total: 4n }).role).toBe('PAUSER');
  });
});

describe('markets that are not on the list', () => {
  const OTHER = `0x${'9'.repeat(64)}` as Hex;
  it('are seen by the USDC that the listed ones do not explain', async () => {
    arc.market = state({ locked: 4_000_000n });
    expect(missingUsdc(await readArc(clients, [ID]))).toBe(6_000_000n);
    arc.market = state({ locked: 10_000_000n });
    expect(missingUsdc(await readArc(clients, [ID]))).toBe(0n);
  });
  it('keep their words in this browser, also when the server sends a shorter list', () => {
    const first = keepWords(null, { markets: [marketJson()] }, '2026-12-29T10:00:00Z');
    const later = keptWords(keepWords(first, { markets: [] }, '2026-12-30T10:00:00Z'));
    expect(later.markets.map((m) => m.id)).toEqual([ID]); expect(later.at).toBe('2026-12-30T10:00:00Z');
    // A copy that was changed does not fit its id, so it is dropped, and a broken one is no copy.
    expect(keptWords(keepWords(null, { markets: [{ ...marketJson(), question: 'Another?' }] }, 'x')).markets).toEqual([]);
    for (const broken of [null, '', '{', '[]', '{"at":1}']) expect(keptWords(broken)).toEqual({ markets: [], at: '' });
  });
  it('are found by their matches on Arc, back to where they explain it', async () => {
    arc.block = 35_000n; arc.other = state({ locked: 6_000_000n });
    events.mockImplementation(async ({ args, fromBlock }: { args?: object; fromBlock: bigint }) => { expect(args).toBeUndefined(); return fromBlock === 15_001n ? [{ args: { marketId: ID } }, { args: { marketId: OTHER } }] : []; });
    expect(await findMarkets(clients, [ID], 6_000_000n, undefined, noWait)).toMatchObject({ ids: [OTHER], whole: true });
    expect(events).toHaveBeenCalledTimes(2);
  });
});

describe('who still waits for a payout', () => {
  it('counts the wallets that get something, and knows when the list is whole', async () => {
    arc.positions = { [ANN]: [6_000_000n, 0n], [BEN]: [0n, 6_000_000n] };
    expect(await waitingWallets(clients, ID, [ANN, BEN], 'yes', 6_000_000n)).toEqual({ wallets: [ANN], amounts: [6_000_000n], due: 6_000_000n, whole: true });
    expect(await waitingWallets(clients, ID, [ANN, BEN], 'cancelled', 6_000_000n)).toEqual({ wallets: [ANN, BEN], amounts: [3_000_000n, 3_000_000n], due: 6_000_000n, whole: true });
    expect(await waitingWallets(clients, ID, [BEN], 'yes', 6_000_000n)).toEqual({ wallets: [], amounts: [], due: 0n, whole: false });
  });
  it('pays 120 wallets in three parts, and never offers one twice', async () => {
    const all = Array.from({ length: 120 }, (_, i) => `0x${String(i + 1).padStart(40, '0')}` as const);
    const wide = { ...clients, publicClient: { ...publicClient, multicall: ({ contracts }: { contracts: Parameters<typeof view>[0][] }) => Promise.all(contracts.map(view)) } } as unknown as typeof clients;
    for (const w of all) arc.positions[w] = [1_000_000n, 0n];
    events.mockResolvedValue(all.map((maker) => ({ args: { maker, taker: BEN } })));
    const known = await findWallets(wide, ID, 'yes', 120_000_000n, undefined, noWait);
    expect(known.seen).toEqual(expect.arrayContaining(all));
    const parts: number[] = [];
    for (let left = 120n; left > 0n;) {
      // What the page does after each part: ask Arc again about the wallets it found.
      const now = await waitingWallets(wide, ID, known.seen, 'yes', left * 1_000_000n);
      expect(now.whole).toBe(true);
      const { part, amount } = nextPart(now);
      expect(amount).toBe(BigInt(part.length) * 1_000_000n);
      parts.push(part.length); left -= BigInt(part.length);
      for (const w of part) arc.positions[w] = [0n, 0n];
    }
    expect(parts).toEqual([50, 50, 20]);
  });
  it('finds them on Arc without our server, going back only as far as needed', async () => {
    arc.block = 25_000n; arc.positions = { [ANN]: [6_000_000n, 0n] };
    events.mockImplementation(async ({ fromBlock }: { fromBlock: bigint }) => (fromBlock === 5_001n ? [{ args: { maker: ANN, taker: BEN } }] : []));
    expect(await findWallets(clients, ID, 'yes', 6_000_000n, undefined, noWait)).toMatchObject({ wallets: [ANN], whole: true });
    expect(events.mock.calls.map(([q]) => [q.fromBlock, q.toBlock])).toEqual([[15_001n, 25_000n], [5_001n, 15_000n]]);
    arc.positions = {}; events.mockClear();
    expect(await findWallets(clients, ID, 'yes', 6_000_000n, undefined, noWait)).toMatchObject({ whole: false });
    expect(events.mock.calls.at(-1)![0].fromBlock).toBe(0n);
  });
  it('goes on from where it stopped, because one search covers only some days of Arc', async () => {
    arc.block = 2_500_000n; arc.positions = { [ANN]: [3_000_000n, 0n], [BEN]: [3_000_000n, 0n] };
    events.mockImplementation(async ({ fromBlock }: { fromBlock: bigint }) => (fromBlock === 2_490_001n ? [{ args: { maker: BEN, taker: ME } }] : fromBlock === 490_001n ? [{ args: { maker: ANN, taker: ME } }] : []));
    let at = await findWallets(clients, ID, 'yes', 6_000_000n, undefined, noWait);
    expect(at).toMatchObject({ wallets: [BEN], whole: false, next: 1_500_000n });
    at = await findWallets(clients, ID, 'yes', 6_000_000n, at, noWait); expect(at).toMatchObject({ whole: false, next: 500_000n });
    at = await findWallets(clients, ID, 'yes', 6_000_000n, at, noWait); expect(at).toMatchObject({ whole: true }); expect(new Set(at.wallets)).toEqual(new Set([ANN, BEN]));
    // The same block is never read twice.
    const from = events.mock.calls.map(([q]) => q.fromBlock); expect(new Set(from).size).toBe(from.length);
  });
  it('waits between two questions, because Arc refuses many in a row', async () => {
    arc.block = 25_000n; arc.positions = {}; events.mockResolvedValue([]);
    const waits: number[] = [];
    await findWallets(clients, ID, 'yes', 6_000_000n, undefined, async (ms) => { waits.push(ms); });
    expect(events).toHaveBeenCalledTimes(3); expect(waits).toEqual([700, 700]);
  });
  it('keeps what it found when Arc refuses halfway, and goes on from there', async () => {
    arc.block = 25_000n; arc.positions = { [ANN]: [3_000_000n, 0n], [BEN]: [3_000_000n, 0n] };
    let refused = false;
    events.mockImplementation(async ({ fromBlock }: { fromBlock: bigint }) => {
      if (fromBlock === 15_001n) return [{ args: { maker: BEN, taker: ME } }];
      if (!refused) { refused = true; throw new Error('rate limit exceeded'); }
      return [{ args: { maker: ANN, taker: ME } }];
    });
    const at = await findWallets(clients, ID, 'yes', 6_000_000n, undefined, noWait);
    expect(at).toMatchObject({ wallets: [BEN], whole: false, next: 15_000n });
    expect(await findWallets(clients, ID, 'yes', 6_000_000n, at, noWait)).toMatchObject({ whole: true });
  });
  it('says that Arc did not answer when the first question already fails', async () => {
    arc.positions = {}; events.mockRejectedValue(new Error('rate limit exceeded'));
    await expect(findWallets(clients, ID, 'yes', 6_000_000n, undefined, noWait)).rejects.toThrow();
  });
});
