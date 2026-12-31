/**
 * What the owner does with the exchange, straight on Arc and signed in the owner's own wallet: results, pause, limits, payouts.
 * Nothing here asks our server, so it works while the server is off. Safe for the browser.
 */
import {
  BaseError, ContractFunctionRevertedError, encodeFunctionData, keccak256, parseAbi, stringToHex, zeroAddress, zeroHash, type Address, type Hex, type PublicClient, type WalletClient,
} from 'viem';
import { PlainError } from '@/lib/v2-trade-ui';
import { confirmed, INSTEAD, rejected, siteExchange, type Clients } from './orders';
import { readMarket, type ExchangeMarket, type Outcome } from './types';
import { exactText } from './words';

export const CONSOLE_ABI = parseAbi([
  'struct MarketState { uint40 closeTime; uint40 cancelTime; uint32 disputeWindow; uint40 proposedAt; uint40 bondHeldAt; uint8 status; uint8 outcome; uint128 locked; uint128 bond; address disputer; }',
  'struct Limits { uint128 order; uint128 market; uint128 total; }',
  'function market(bytes32 marketId) view returns (MarketState)',
  'function positions(bytes32 marketId, address wallet) view returns (uint128 yes, uint128 no)',
  'function marketPaused(bytes32 marketId) view returns (bool)',
  'function paused() view returns (bool)',
  'function limits() view returns (uint128 order, uint128 market, uint128 total)',
  'function pendingLimits() view returns (uint128 order, uint128 market, uint128 total)',
  'function pendingLimitsAt() view returns (uint64)',
  'function treasury() view returns (address)',
  'function pendingTreasury() view returns (address)',
  'function pendingTreasuryAt() view returns (uint64)',
  'function totalLocked() view returns (uint256)',
  'function totalBonds() view returns (uint256)',
  'function totalUnpaid() view returns (uint256)',
  'function feesOwed() view returns (uint256)',
  'function unpaid(address wallet) view returns (uint256)',
  'function hasRole(bytes32 role, address account) view returns (bool)',
  'function arbiterFrom(address arbiter) view returns (uint256)',
  'function propose(bytes32 marketId, uint8 outcome)',
  'function dispute(bytes32 marketId)',
  'function rule(bytes32 marketId, uint8 outcome)',
  'function finalize(bytes32 marketId)',
  'function cancelExpired(bytes32 marketId)',
  'function releaseHeldBond(bytes32 marketId, bool toDisputer)',
  'function payOut(bytes32 marketId, address[] wallets)',
  'function sendFees()',
  'function sendUnpaid(address wallet)',
  'function setPaused(bool paused_)',
  'function setMarketPaused(bytes32 marketId, bool paused_)',
  'function lowerLimits(Limits next)',
  'event Matched(bytes32 indexed marketId, address indexed maker, address indexed taker, bytes32 makerHash, bytes32 takerHash, bool makerBuys, bool makerYes, bool takerBuys, bool takerYes, uint8 priceCents, uint256 amount, uint256 takerFee)',
  'error AccessControlUnauthorizedAccount(address account, bytes32 neededRole)',
  'error WrongStatus()', 'error TooEarly()', 'error TooLate()', 'error NothingToDo()', 'error InvalidOutcome()', 'error InvalidSetup()', 'error OutOfGas()',
]);
const USDC_VIEW = parseAbi(['function balanceOf(address account) view returns (uint256)']);

const HOUR = 3_600;
/** The arbiter's time after the dispute window (ARBITRATION_WINDOW), and how long a bond nobody decided about is kept (HELD_BOND_TIMEOUT). */
const RULING = 48 * HOUR;
export const HELD_BOND = 30 * 24 * HOUR;
/** Wallets in one payout. The server uses the same number, which fits a block. */
export const PAY_AT_ONCE = 50;

export const ROLES = ['OPERATOR', 'PROPOSER', 'ARBITER', 'PAUSER', 'ADMIN'] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_IDS: Hex[] = ROLES.map((role) => (role === 'ADMIN' ? zeroHash : keccak256(stringToHex(`${role}_ROLE`))));
const roleId = (role: Role) => ROLE_IDS[ROLES.indexOf(role)];

// ------------------------------------------------------------------------------------------------- the state

const STATUS = ['none', 'open', 'proposed', 'disputed', 'final'] as const;
const OUTCOMES = [null, 'yes', 'no', 'cancelled'] as const;
export const outcomeNumber = (o: Outcome): number => OUTCOMES.indexOf(o);

export type ArcMarket = {
  closeTime: number; cancelTime: number; disputeWindow: number; proposedAt: number; bondHeldAt: number;
  /** `none`: never matched, so the contract does not know it. */
  status: (typeof STATUS)[number];
  /** The proposed result until the status is final. */
  outcome: Outcome | null; locked: bigint; bond: bigint; disputer: Address; paused: boolean;
};
export type Limits = { order: bigint; market: bigint; total: bigint };
export type ArcState = {
  /** Arc's own time, and the block all of this is from. */
  now: number; block: bigint;
  paused: boolean; limits: Limits; raise: { limits: Limits; at: number } | null; treasury: Address; newTreasury: { address: Address; at: number } | null;
  money: { held: bigint; owed: bigint; locked: bigint; bonds: bigint; kept: bigint; fees: bigint };
  markets: Map<Hex, ArcMarket>;
};
type Reader = Pick<Clients, 'publicClient' | 'exchange'>;

type RawMarket = Omit<ArcMarket, 'status' | 'outcome' | 'paused'> & { status: number; outcome: number };
const limitsOf = ([order, market, total]: readonly [bigint, bigint, bigint]): Limits => ({ order, market, total });

/** Everything the console shows, at one block. Throws when a part of it cannot be read. */
export async function readArc({ publicClient, exchange, usdc }: Reader & Pick<Clients, 'usdc'>, ids: readonly Hex[]): Promise<ArcState> {
  const address = siteExchange({ exchange });
  const { timestamp, number: block } = await publicClient.getBlock({ blockTag: 'latest' });
  const ask = (functionName: string, args: readonly unknown[] = []) => ({ address, abi: CONSOLE_ABI, functionName, args });
  const globals = ['paused', 'limits', 'pendingLimits', 'pendingLimitsAt', 'treasury', 'pendingTreasury', 'pendingTreasuryAt', 'totalLocked', 'totalBonds', 'totalUnpaid', 'feesOwed'];
  const contracts = [{ address: usdc, abi: USDC_VIEW, functionName: 'balanceOf', args: [address] }, ...globals.map((g) => ask(g)), ...ids.flatMap((id) => [ask('market', [id]), ask('marketPaused', [id])])];
  // Without a helper contract of its own, so it works on every chain, the private one included.
  const out = await publicClient.multicall({ contracts: contracts as never, allowFailure: false, deployless: true, blockNumber: block }) as unknown[];
  const [held, paused, limits, next, nextAt, treasury, newTreasury, newTreasuryAt, locked, bonds, kept, fees] = out as [
    bigint, boolean, [bigint, bigint, bigint], [bigint, bigint, bigint], bigint, Address, Address, bigint, bigint, bigint, bigint, bigint];
  const own = out.slice(contracts.length - ids.length * 2);
  return {
    now: Number(timestamp), block, paused, limits: limitsOf(limits), treasury,
    raise: nextAt === 0n ? null : { limits: limitsOf(next), at: Number(nextAt) },
    newTreasury: newTreasury === zeroAddress ? null : { address: newTreasury, at: Number(newTreasuryAt) },
    money: { held, locked, bonds, kept, fees, owed: locked + bonds + kept + fees },
    markets: new Map(ids.map((id, i) => {
      const m = own[i * 2] as RawMarket;
      return [id, { ...m, status: STATUS[m.status], outcome: OUTCOMES[m.outcome], paused: own[i * 2 + 1] as boolean }];
    })),
  };
}

export async function rolesOf({ publicClient, exchange }: Reader, wallet: Address): Promise<Role[]> {
  const address = siteExchange({ exchange });
  const has = await publicClient.multicall({ contracts: ROLE_IDS.map((id) => ({ address, abi: CONSOLE_ABI, functionName: 'hasRole' as const, args: [id, wallet] as const })), allowFailure: false, deployless: true });
  return ROLES.filter((_, i) => has[i]);
}

/** From when this arbiter may rule: 2 days after it was named. 0 for the one of the deployment, which does not wait. */
export const arbiterFrom = async ({ publicClient, exchange }: Reader, wallet: Address): Promise<number> =>
  Number(await publicClient.readContract({ address: siteExchange({ exchange }), abi: CONSOLE_ABI, functionName: 'arbiterFrom', args: [wallet] }));

// ------------------------------------------------------------------------------------------------- the next step

export type Stage = 'unknown' | 'trading' | 'closing' | 'unused' | 'propose' | 'late' | 'expired' | 'window' | 'finalize' | 'early' | 'disputed' | 'pay' | 'bond' | 'done';
type Times = Pick<ArcMarket, 'cancelTime' | 'disputeWindow'>;
/** The last second the contract takes a result: the dispute window and the arbiter's time must fit before the cancel time. */
export const lastCall = (m: Times): number => m.cancelTime - m.disputeWindow - RULING;
export const disputeEnds = (m: Pick<ArcMarket, 'proposedAt' | 'disputeWindow'>): number => m.proposedAt + m.disputeWindow;

/** What the contract allows next, by the same comparisons. `words` is null for a market whose text is not known here. */
export function stageOf(words: Pick<ExchangeMarket, 'tradingEnds'> | null, m: ArcMarket, now: number): Stage {
  if (m.status === 'none') return !words ? 'unknown' : now < words.tradingEnds ? 'trading' : 'unused';
  if (m.status === 'final') return m.locked > 0n ? 'pay' : m.bondHeldAt > 0 ? 'bond' : 'done';
  // Nobody can cancel a proposed result away, whatever the time is.
  if (m.status === 'proposed') return now < disputeEnds(m) ? 'window' : 'finalize';
  if (now >= m.cancelTime) return 'expired';
  // The arbiter rules only after the dispute window, also when the dispute came at once.
  if (m.status === 'disputed') return now < disputeEnds(m) ? 'early' : 'disputed';
  if (now < m.closeTime) return words && now >= words.tradingEnds ? 'closing' : 'trading';
  return now <= lastCall(m) ? 'propose' : 'late';
}

export const STAGE_TITLE: Record<Stage, string> = {
  unknown: 'Not known on Arc', trading: 'Open', closing: 'Trading ended', unused: 'Ended without a trade', propose: 'Waiting for a result', late: 'Too late for a result', expired: 'Past its last moment',
  window: 'In the dispute window', finalize: 'Ready to be final', early: 'Disputed, too early to rule', disputed: 'Disputed', pay: 'Final, payouts wait', bond: 'Final, a bond is kept', done: 'Finished',
};

export type Row = { id: Hex; words: ExchangeMarket | null; market: ArcMarket; stage: Stage };
const deadline = ({ stage, market, words }: Row): number => {
  if (stage === 'propose') return lastCall(market);
  if (stage === 'window' || stage === 'early') return disputeEnds(market);
  if (stage === 'disputed' || stage === 'late') return market.cancelTime;
  if (stage === 'trading' || stage === 'closing') return market.closeTime || words?.closeTime || 0;
  // Nothing is lost by waiting, but somebody waits for USDC.
  return Number.MAX_SAFE_INTEGER;
};
const GROUPS: [string, Stage[]][] = [
  ['Needs you now', ['propose', 'window', 'disputed', 'expired', 'finalize', 'pay', 'bond']],
  ['Waiting, nothing to do yet', ['closing', 'early', 'late']],
  ['Open', ['trading']],
  ['Not known on Arc', ['unknown']],
  ['Nothing to do: ended without a trade', ['unused']],
  ['Finished', ['done']],
];
/** One list, the nearest deadline first. */
export const groupMarkets = (rows: readonly Row[]): { title: string; rows: Row[] }[] =>
  GROUPS.map(([title, stages]) => ({ title, rows: rows.filter((r) => stages.includes(r.stage)).sort((a, b) => deadline(a) - deadline(b)) })).filter((g) => g.rows.length > 0);

// ------------------------------------------------------------------------------------------------- the words

type Raw = { id?: unknown };
const rawList = (v: unknown): Raw[] => { const list = (v as { markets?: unknown } | null)?.markets; return Array.isArray(list) ? list.filter((m): m is Raw => Boolean(m) && typeof m === 'object') : []; };
const parsed = (text: string | null): { at: string; markets: Raw[] } => {
  try { const v = JSON.parse(text ?? '') as { at?: unknown }; return typeof v?.at === 'string' ? { at: v.at, markets: rawList(v) } : { at: '', markets: [] }; } catch { return { at: '', markets: [] }; }
};
/** What this browser keeps of the lists it got. A market the server leaves out later keeps its words, because it can still hold USDC. */
export function keepWords(kept: string | null, sent: unknown, at: string): string {
  const now = rawList(sent); const ids = new Set(now.map((m) => m.id));
  return JSON.stringify({ at, markets: [...now, ...parsed(kept).markets.filter((m) => !ids.has(m.id))] });
}
/** The kept markets. Each text is checked against the id of its market, so a changed copy is dropped. */
export function keptWords(kept: string | null): { markets: ExchangeMarket[]; at: string } {
  const { at, markets } = parsed(kept);
  return { at, markets: markets.flatMap((m) => { try { return [readMarket(m)]; } catch { return []; } }) };
}

// ------------------------------------------------------------------------------------------------- the actions

type Read = (functionName: string, args?: readonly unknown[]) => Promise<unknown>;
export type Action = {
  label: string; functionName: string; args: readonly unknown[];
  /** Null: anyone can. */
  role: Role | null;
  /** What the owner reads before signing. */
  summary: [string, string][]; warning?: string; done: string;
  /** Whether Arc is already as this would make it. Asked before sending, after it, and before a second try. */
  settled: (read: Read) => Promise<boolean>;
  /** What a refusal without a name of the contract means here. */
  refused?: string;
};

export const RESULT_WORDS: Record<Outcome, string> = {
  yes: 'YES. Every YES token pays 1 USDC and every NO token pays nothing.',
  no: 'NO. Every NO token pays 1 USDC and every YES token pays nothing.',
  cancelled: 'Cancelled. Every token pays 0.50 USDC, YES and NO alike.',
};
type Words = ExchangeMarket | null;
const about = (id: Hex, words: Words): [string, string][] => [
  ...(words ? [['Question', words.question], ['Source', `${words.sourceName}, ${words.sourceUrl}`]] as [string, string][] : []), ['Market', id],
];
const unknownWords = (words: Words) => (words ? {} : { warning: 'The question of this market is not known here, because the exchange server did not give it. Go on only when you are sure which market this id is.' });
const statusIs = (id: Hex, ...of: number[]) => async (read: Read) => of.includes((await read('market', [id]) as RawMarket).status);
const usdc = (raw: bigint) => exactText(raw, 'USDC');
const limitText = (l: Limits) => `one order ${usdc(l.order)}, one market ${usdc(l.market)}, all markets ${usdc(l.total)}`;

export const actions = {
  propose: (id: Hex, words: Words, outcome: Outcome, disputeWindow: number): Action => ({
    label: 'Propose this result', functionName: 'propose', args: [id, outcomeNumber(outcome)], role: 'PROPOSER',
    summary: [...about(id, words), ['Result', RESULT_WORDS[outcome]], ['After that', `anyone can dispute it for ${Math.round(disputeWindow / HOUR)} hours. You cannot take it back.`]],
    ...unknownWords(words), done: 'The result is proposed. It can be disputed now, and becomes final when you finalize it after the dispute window.', settled: statusIs(id, 2, 3, 4),
  }),
  finalize: (id: Hex, words: Words, outcome: Outcome): Action => ({
    label: 'Finalize', functionName: 'finalize', args: [id], role: null,
    summary: [...about(id, words), ['Result', RESULT_WORDS[outcome]], ['After that', 'the result can never change, and the wallets are paid.']],
    ...unknownWords(words), done: 'The result is final. The exchange server pays the wallets now.', settled: statusIs(id, 4),
  }),
  rule: (id: Hex, words: Words, outcome: Outcome, proposed: Outcome): Action => ({
    label: 'Rule', functionName: 'rule', args: [id, outcomeNumber(outcome)], role: 'ARBITER',
    summary: [...about(id, words), ['Proposed', RESULT_WORDS[proposed]], ['Your ruling', RESULT_WORDS[outcome]],
      ['The bond', outcome === proposed ? 'joins the fees, because the proposal was right.' : 'goes back to the wallet that disputed.'], ['After that', 'the result is final at once and can never change.']],
    ...unknownWords(words), done: 'The ruling is final. The exchange server pays the wallets now.', settled: statusIs(id, 4),
  }),
  cancelExpired: (id: Hex, words: Words): Action => ({
    label: 'Cancel this market', functionName: 'cancelExpired', args: [id], role: null,
    summary: [...about(id, words), ['Result', RESULT_WORDS.cancelled], ['Why', 'nobody settled it before its last moment.']],
    ...unknownWords(words), done: 'The market is cancelled. Every token pays 0.50 USDC.', settled: statusIs(id, 4),
  }),
  releaseBond: (id: Hex, words: Words, toDisputer: boolean, bond: bigint, disputer: Address, anyone: boolean): Action => ({
    label: toDisputer ? 'Send the bond back' : 'Move the bond to the fees', functionName: 'releaseHeldBond', args: [id, toDisputer], role: anyone ? null : 'ARBITER',
    summary: [...about(id, words), ['Bond', usdc(bond)], ['It goes', toDisputer ? `back to ${disputer}, the wallet that disputed.` : 'to the fees, because the dispute was wrong.']],
    done: toDisputer ? 'The bond went back to the wallet that disputed.' : 'The bond joined the fees.', settled: async (read) => (await read('market', [id]) as RawMarket).bondHeldAt === 0,
  }),
  payOut: (id: Hex, wallets: Address[], due: bigint): Action => ({
    label: `Pay ${wallets.length} ${wallets.length === 1 ? 'wallet' : 'wallets'}`, functionName: 'payOut', args: [id, wallets], role: null,
    summary: [['Market', id], ['Wallets', String(wallets.length)], ['They get', `${usdc(due)}, from the exchange and not from your wallet. You pay only the network fee.`]],
    done: 'The wallets are paid.',
    settled: async (read) => (await Promise.all(wallets.map((w) => read('positions', [id, w])))).every((p) => (p as bigint[])[0] === 0n && (p as bigint[])[1] === 0n),
  }),
  pause: (paused: boolean): Action => ({
    label: paused ? 'Pause all matches' : 'Resume all matches', functionName: 'setPaused', args: [paused], role: 'PAUSER',
    summary: [['Markets', 'all'], ['Effect', paused ? 'no new match anywhere. Results, payouts and cancelling orders go on.' : 'matches are possible again, in every market that is not paused by itself.']],
    done: paused ? 'All matches are paused.' : 'Matches are possible again.', settled: async (read) => await read('paused') === paused,
  }),
  pauseMarket: (id: Hex, words: Words, paused: boolean): Action => ({
    label: paused ? 'Pause' : 'Resume', functionName: 'setMarketPaused', args: [id, paused], role: 'PAUSER',
    summary: [...about(id, words), ['Effect', paused ? 'no new match in this market. Its result and payouts go on.' : 'matches are possible again in this market.']],
    done: paused ? 'This market is paused.' : 'This market is open for matches again.', settled: async (read) => await read('marketPaused', [id]) === paused,
  }),
  lowerLimits: (next: Limits, now: Limits): Action => ({
    label: 'Lower the limits', functionName: 'lowerLimits', args: [next], role: 'PAUSER',
    summary: [['Now', limitText(now)], ['New', limitText(next)], ['After that', 'only the admin can raise them again, and that takes 2 days. A raise that is already on its way is dropped.']],
    done: 'The limits are lower now.', settled: async (read) => (await read('limits') as bigint[]).every((n, i) => n === [next.order, next.market, next.total][i]),
  }),
  sendUnpaid: (wallet: Address, amount: bigint): Action => ({
    label: 'Send it again', functionName: 'sendUnpaid', args: [wallet], role: null,
    summary: [['Wallet', wallet], ['It gets', `${usdc(amount)}, which the exchange kept because USDC refused the payment. It can only go to this wallet.`]],
    done: 'The wallet has its USDC.', refused: 'USDC still refuses payments to this wallet. The exchange goes on keeping the amount for it.', settled: async (read) => await read('unpaid', [wallet]) === 0n,
  }),
  sendFees: (fees: bigint, treasury: Address): Action => ({
    label: 'Send the fees to the treasury', functionName: 'sendFees', args: [], role: null,
    summary: [['Fees', usdc(fees)], ['Treasury', treasury]], done: 'The fees are in the treasury.', settled: async (read) => await read('feesOwed') === 0n,
  }),
};

/** Why these limits cannot be set, or null. The contract refuses the same. */
export function limitsProblem(next: Limits, now: Limits): string | null {
  if (next.order <= 0n || next.order > next.market || next.market > next.total) return 'Each limit must be above zero, and none above the next one: order, market, all markets.';
  if (next.order > now.order || next.market > now.market || next.total > now.total) return 'A limit can only go down here. Raising one belongs to the admin.';
  return next.order === now.order && next.market === now.market && next.total === now.total ? 'These are the limits now.' : null;
}

/** The transaction as bytes, for a wallet that is not connected here, such as a Safe. */
export const callData = (functionName: 'rule' | 'dispute', args: readonly unknown[]): Hex => encodeFunctionData({ abi: CONSOLE_ABI, functionName, args } as never);

// ------------------------------------------------------------------------------------------------- sending

const NO_ANSWER = 'Arc does not answer right now. Nothing was sent. Try again in a moment.';
const REFUSED: Record<string, string> = {
  TooEarly: 'It is too early for this on Arc.', TooLate: 'It is too late for this on Arc.', WrongStatus: 'The market is no longer in the state for this.', NothingToDo: 'There is nothing to do any more.',
  InvalidSetup: 'The exchange does not take these numbers.', AccessControlUnauthorizedAccount: 'This wallet does not have the role for it.', OutOfGas: 'Too many wallets at once.',
};
/** What the contract said, or null when the trouble is the connection. */
function refusal(error: unknown, a: Action): string | null {
  const found = error instanceof BaseError ? error.walk((e) => e instanceof ContractFunctionRevertedError) : null;
  if (!(found instanceof ContractFunctionRevertedError)) return null;
  return `${REFUSED[found.data?.errorName ?? ''] ?? a.refused ?? 'The exchange would not accept this now.'} Nothing was sent.`;
}
const reader = (publicClient: PublicClient, address: Address): Read => (functionName, args = []) => publicClient.readContract({ address, abi: CONSOLE_ABI, functionName, args } as never);
const orNoAnswer = <T>(asked: Promise<T>): Promise<T> => asked.catch(() => { throw new PlainError(NO_ANSWER); });
const requestOf = (clients: Clients, a: Action) =>
  ({ address: siteExchange(clients), abi: CONSOLE_ABI, functionName: a.functionName, args: a.args, account: clients.account, chain: clients.chain }) as unknown as Parameters<WalletClient['writeContract']>[0];

/** The right networks, a contract at its address, and a wallet with the role. Asks the wallet for nothing. Throws the sentence to show. */
export async function checkSigner(clients: Clients, role: Role | null): Promise<void> {
  const { chain, publicClient, walletClient, account } = clients;
  const exchange = siteExchange(clients);
  const [chainId, code] = await orNoAnswer(Promise.all([publicClient.getChainId(), publicClient.getCode({ address: exchange })]));
  if (chainId !== chain.id) throw new PlainError('This page reads another network than it should. Nothing was sent.');
  if (!code || code === '0x') throw new PlainError('There is no exchange at its address on this network. Nothing was sent.');
  const walletChain = await walletClient.getChainId().catch(() => { throw new PlainError('Your wallet does not answer. Nothing was sent.'); });
  if (walletChain !== chain.id) throw new PlainError(`Switch your wallet to ${chain.name} first. Nothing was sent.`);
  if (role && !await orNoAnswer(reader(publicClient, exchange)('hasRole', [roleId(role), account]))) throw new PlainError(`This needs the ${role} role, and the connected wallet does not have it. Nothing was sent.`);
}

/** Every check before a transaction. */
export async function prepare(clients: Clients, a: Action): Promise<void> {
  const { publicClient } = clients;
  await checkSigner(clients, a.role);
  const read = reader(publicClient, siteExchange(clients));
  if (await orNoAnswer(a.settled(read))) throw new PlainError('This is already done on Arc. Nothing was sent.');
  try {
    await publicClient.simulateContract(requestOf(clients, a) as unknown as Parameters<PublicClient['simulateContract']>[0]);
  } catch (error) {
    throw new PlainError(refusal(error, a) ?? NO_ANSWER);
  }
}

export type Sent = { state: 'done' | 'unknown' | 'failed'; text: string; hash: Hex | null };
const FAILED = 'The transaction did not go through on Arc. Nothing changed.';

/** Checks again, asks the wallet once, and waits for Arc. */
export async function send(clients: Clients, a: Action): Promise<Sent> {
  await prepare(clients, a);
  let hash: Hex;
  try {
    hash = await clients.walletClient.writeContract(requestOf(clients, a));
  } catch (error) {
    if (rejected(error)) throw new PlainError('You did not confirm it in your wallet, so nothing changed.');
    return { state: 'unknown', hash: null, text: 'Your wallet gave no clear answer, so it is not known yet whether it was sent. Look at the activity in your wallet, then check again here.' };
  }
  const sent = await confirmed(clients.publicClient, hash);
  if (!sent) return { state: 'unknown', hash, text: 'Arc has not confirmed it, so it is not known yet whether it went through.' };
  if (sent.result === 'instead') return { state: 'failed', hash: sent.hash, text: INSTEAD };
  return sent.result === 'success' ? { state: 'done', hash: sent.hash, text: a.done } : { state: 'failed', hash: sent.hash, text: FAILED };
}

/** Before a second try: what became of the transaction, and what Arc says now. */
export async function checkAgain({ publicClient, exchange }: Reader, a: Action, hash: Hex | null): Promise<Sent> {
  const done = await orNoAnswer(a.settled(reader(publicClient, siteExchange({ exchange }))));
  if (done) return { state: 'done', hash, text: a.done };
  const receipt = hash && await publicClient.getTransactionReceipt({ hash }).catch(() => null);
  if (receipt) return receipt.status === 'success' ? { state: 'done', hash, text: a.done } : { state: 'failed', hash, text: FAILED };
  return { state: 'unknown', hash, text: 'Arc does not show it yet. It can still arrive. A second try does no harm: the exchange takes this only once.' };
}

// ------------------------------------------------------------------------------------------------- payouts

/** `whole`: these wallets explain all USDC the market still holds, so nobody is missing. */
export type Waiting = { wallets: Address[]; /** What each of them gets. */ amounts: bigint[]; due: bigint; whole: boolean };

/** Which of these wallets still get something. Arc says so, whoever named them. */
export async function waitingWallets({ publicClient, exchange }: Reader, id: Hex, wallets: readonly Address[], outcome: Outcome, locked: bigint): Promise<Waiting> {
  const address = siteExchange({ exchange });
  const held = wallets.length === 0 ? [] : await publicClient.multicall({ contracts: wallets.map((w) => ({ address, abi: CONSOLE_ABI, functionName: 'positions' as const, args: [id, w] as const })), allowFailure: false, deployless: true });
  const dues = held.map(([yes, no]) => (outcome === 'yes' ? yes : outcome === 'no' ? no : (yes + no) / 2n));
  const due = dues.reduce((a, b) => a + b, 0n);
  return { wallets: wallets.filter((_, i) => dues[i] > 0n), amounts: dues.filter((d) => d > 0n), due, whole: due === locked };
}

/** The wallets of the next transaction and what they get together. */
export const nextPart = ({ wallets, amounts }: Waiting): { part: Address[]; amount: bigint } =>
  ({ part: wallets.slice(0, PAY_AT_ONCE), amount: amounts.slice(0, PAY_AT_ONCE).reduce((a, b) => a + b, 0n) });

export const unpaidOf = ({ publicClient, exchange }: Reader, wallet: Address): Promise<bigint> =>
  publicClient.readContract({ address: siteExchange({ exchange }), abi: CONSOLE_ABI, functionName: 'unpaid', args: [wallet] });

// ------------------------------------------------------------------------------------------------- the matches on Arc

/** Arc answers for this many blocks at once. It makes about two a second, so one search covers some six days and takes about two minutes. */
const BLOCKS = 10_000n;
const MOST_LOOKS = 100;
/** Arc refuses more than about ten questions in a row. With this pause it answered 63 of 63 (30 December 2026). */
const PAUSE_MS = 700;
type Wait = (ms: number) => Promise<unknown>;
const sleep: Wait = (ms) => new Promise((done) => { setTimeout(done, ms); });
type Match = { marketId?: Hex; maker?: Address; taker?: Address };
/**
 * Reads matches from the newest back, until `enough` says so. Gives the block to go on from, or null when there is no older one.
 * When Arc refuses halfway, what was read stays and the next search goes on from there.
 */
async function walkBack({ publicClient, exchange }: Reader, marketId: Hex | null, from: bigint | undefined, wait: Wait, enough: (matches: Match[]) => Promise<boolean>): Promise<bigint | null> {
  let to = from ?? await publicClient.getBlockNumber();
  for (let look = 0; look < MOST_LOOKS; look++) {
    if (look > 0) await wait(PAUSE_MS);
    const start = to >= BLOCKS ? to - BLOCKS + 1n : 0n;
    let done: boolean;
    try {
      const logs = await publicClient.getContractEvents({ address: siteExchange({ exchange }), abi: CONSOLE_ABI, eventName: 'Matched', ...(marketId ? { args: { marketId } } : {}), fromBlock: start, toBlock: to });
      done = logs.length > 0 && await enough(logs.map((l) => l.args as Match));
    } catch (error) {
      if (look === 0) throw error;
      return to;
    }
    if (start === 0n) return null;
    to = start - 1n;
    if (done) break;
  }
  return to;
}

/** `seen`: every wallet that had a match, for asking Arc again after a part is paid. `next`: where the next search goes on. */
export type FoundWallets = Waiting & { seen: Address[]; next: bigint | null };
/** Who still waits, without our server: the matches of the market until every USDC is explained. `before` is an earlier search that did not get there. */
export async function findWallets(clients: Reader, id: Hex, outcome: Outcome, locked: bigint, before?: Pick<FoundWallets, 'seen' | 'next'>, wait: Wait = sleep): Promise<FoundWallets> {
  const seen = new Set<Address>(before?.seen);
  let waiting = await waitingWallets(clients, id, [...seen], outcome, locked);
  if (waiting.whole) return { ...waiting, seen: [...seen], next: before?.next ?? null };
  const next = await walkBack(clients, id, before?.next ?? undefined, wait, async (matches) => {
    const known = seen.size;
    for (const { maker, taker } of matches) { if (maker) seen.add(maker); if (taker) seen.add(taker); }
    if (seen.size > known) waiting = await waitingWallets(clients, id, [...seen], outcome, locked);
    return waiting.whole;
  });
  return { ...waiting, seen: [...seen], next };
}

/** USDC locked in markets this state does not have. All of it is from one block, so any difference is a market nobody listed. */
export const missingUsdc = (arc: ArcState): bigint => arc.money.locked - [...arc.markets.values()].reduce((sum, m) => sum + m.locked, 0n);

export type FoundMarkets = { ids: Hex[]; whole: boolean; next: bigint | null };
/** The markets behind that USDC, by their matches on Arc. `listed` are the ones that are known already. */
export async function findMarkets(clients: Reader, listed: readonly Hex[], missing: bigint, before?: FoundMarkets, wait: Wait = sleep): Promise<FoundMarkets> {
  const { publicClient, exchange } = clients;
  const known = new Set<Hex>([...listed, ...before?.ids ?? []]);
  const ids = [...before?.ids ?? []];
  let explained = 0n;
  const next = await walkBack(clients, null, before?.next ?? undefined, wait, async (matches) => {
    const fresh = [...new Set(matches.flatMap((m) => (m.marketId && !known.has(m.marketId) ? [m.marketId] : [])))];
    for (const id of fresh) {
      known.add(id);
      const { locked } = await publicClient.readContract({ address: siteExchange({ exchange }), abi: CONSOLE_ABI, functionName: 'market', args: [id] });
      if (locked > 0n) { ids.push(id); explained += locked; }
    }
    return explained >= missing;
  });
  return { ids, whole: explained >= missing, next };
}
