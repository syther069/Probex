import { createPublicClient, createWalletClient, erc20Abi, hexToString, http, type Address, type Hash, type PublicClient } from 'viem';
import { activeArcNetworkId, resolveArcRpcUrl } from '@/lib/arc-network';
import { arcChain } from '@/lib/contracts';
import { ARCSIGNAL_FACTORY_V2_1_ABI, ARCSIGNAL_MARKET_V2_1_ABI, SETTLEMENT_ORACLE_V2_1_ABI } from '@/lib/contracts-v2_1';
import type { NetworkId } from '@/lib/networks';
import type { CryptoPriceObservation } from '@/lib/oracle-policy';
import { getSigner, SignerRefused, type SignerRole } from '@/lib/signer';
import { ARC_USDC_ADDRESS } from '@/lib/v2_1-trade';
import { creationTarget } from '@/lib/v2-creation-target';
import { v2MarketStateLabel, v2OracleStateLabel } from '@/lib/v2-indexer-helpers';
import { isIntentId } from '@/lib/x-intents-decide';
import { RECEIPT_TIMEOUT_MS } from '@/lib/x-intents-publish';
import {
  batchActionResult, closeEligibility, disputeEnd, marketPhase, PHASE_LABEL, proposeEligibility, requestEligibility, settleEligibility,
  settleGate, settleKindGate, voidEligibility, withGasMargin, type MarketSnapshot, type ProposeChoice, type Refusal,
} from '@/lib/x-intents-settle';
import { getIntent } from '@/lib/x-intents-store';
import { ActionRefused, type ActionHandler, type Payload, type RunOutcome } from './action-types';
import { priceResult, recordPriceProposal } from './price-result';
import { assertUnchanged } from './queue-actions';

/**
 * Console actions that send a transaction: close trading early, request resolution, propose a result, finalize it after
 * the dispute window, void an expired market, and pause or resume trading. Nothing settles by itself, so these cover every
 * V2.1 market. Each one reads the chain, checks who may call, simulates, then sends once.
 * Settlement stays behind ENABLE_X_INTENTS_SETTLE and the testnet-only guard (settleGate). Pausing has no such gate:
 * it must work whenever markets are live.
 */
const ZERO = /^0x0{40}$/i;
const BYTES32 = /^0x[0-9a-fA-F]{64}$/;
const short = (error: unknown) => (error instanceof Error ? ((error as { shortMessage?: string }).shortMessage ?? error.message) : String(error)).replace(/\s+/g, ' ').slice(0, 300);
const at = (seconds: bigint) => new Date(Number(seconds) * 1000).toISOString();

type Call = { address: Address; abi: unknown; functionName: string; args: unknown[] };
type Chain = { client: PublicClient; transport: ReturnType<typeof http>; factory: Address };

function connect(): Chain {
  const target = creationTarget();
  if (target?.generation !== 'v2.1') throw new ActionRefused('V2.1 is not the creation target', 503);
  const transport = http(resolveArcRpcUrl(), { retryCount: 2, retryDelay: 250, timeout: 8_000 });
  return { client: createPublicClient({ chain: arcChain, transport }) as PublicClient, transport, factory: target.address };
}

const readFactory = (c: Chain, functionName: string, args: unknown[] = []) => c.client.readContract({
  address: c.factory, abi: ARCSIGNAL_FACTORY_V2_1_ABI, functionName, args,
} as unknown as Parameters<PublicClient['readContract']>[0]) as Promise<unknown>;

/** The market address always comes from the factory, never from the browser. */
async function marketOf(c: Chain, marketId: unknown): Promise<Address> {
  if (typeof marketId !== 'string' || !BYTES32.test(marketId)) throw new ActionRefused('Invalid market id', 400);
  const market = await readFactory(c, 'marketById', [marketId]).catch(() => null) as Address | null;
  if (!market || ZERO.test(market)) throw new ActionRefused('The factory has no market with this id');
  return market;
}

async function signerFor(network: NetworkId, role: SignerRole, c: Chain) {
  try {
    return await getSigner(network, role, c.client);
  } catch (error) {
    if (error instanceof SignerRefused) throw new ActionRefused(error.message, 503);
    throw error;
  }
}

async function requireRole(c: Chain, role: 'RESOLUTION_OPERATOR_ROLE' | 'PAUSER_ROLE', account: Address, message: string) {
  if (!await readFactory(c, 'hasRole', [await readFactory(c, role), account])) throw new ActionRefused(message, 503);
}

/** The market function each factory batch call runs. */
const MARKET_CALL = {
  batchCloseEarly: 'closeEarly', batchRequestResolution: 'requestResolution', batchSettleResolution: 'settleResolution', batchVoidExpired: 'voidExpiredMarket',
} as const;
type BatchCall = keyof typeof MARKET_CALL;

/**
 * Gas for the market's own call, made by the factory. The factory catches a failing market call, so its own estimate and
 * simulation succeed when that call runs out of gas or reverts: only this one shows what it needs, and that it works.
 */
const marketCallGas = (c: Chain, market: Address, batch: BatchCall): Promise<bigint> => c.client.estimateContractGas({
  account: c.factory, address: market, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: MARKET_CALL[batch] as 'settleResolution',
});

/**
 * Simulates, then sends once. Before the send every failure is a refusal. After it nothing is ever called failed
 * unless the chain says so: no answer means unknown, and the owner checks the hash.
 */
async function send(
  network: NetworkId, role: SignerRole, c: Chain, call: Call, sent: (hash: string) => Promise<void>, market: Address | null,
): Promise<RunOutcome> {
  const account = await signerFor(network, role, c);
  let simulated: object;
  let marketGas = 0n;
  try {
    if (market) marketGas = await marketCallGas(c, market, call.functionName as BatchCall);
    ({ request: simulated } = await c.client.simulateContract({ account, ...call } as Parameters<PublicClient['simulateContract']>[0]));
  } catch (error) {
    throw new ActionRefused(`The transaction would revert: ${short(error)}`);
  }
  const gas = withGasMargin(marketGas + await c.client.estimateContractGas({ account, ...call } as Parameters<PublicClient['estimateContractGas']>[0]));
  const wallet = createWalletClient({ chain: arcChain, transport: c.transport, account });
  let hash: Hash;
  try {
    hash = await wallet.writeContract({ ...simulated, gas } as Parameters<typeof wallet.writeContract>[0]);
  } catch (error) {
    return { status: 'unknown', message: `The send did not complete and may or may not have reached the network. Check the market before trying again. ${short(error)}` };
  }
  await sent(hash);
  const receipt = await c.client.waitForTransactionReceipt({ hash, confirmations: 1, timeout: RECEIPT_TIMEOUT_MS }).catch(() => null);
  if (!receipt) return { status: 'unknown', message: 'Sent, but not confirmed yet. Check the transaction on the explorer.' };
  if (receipt.status !== 'success') return { status: 'failed', message: 'The transaction reverted.' };
  if (market) {
    const batch = batchActionResult(receipt.logs ?? [], c.factory, market);
    if (!batch.ok) return { status: 'failed', message: `${batch.reason}. The transaction was mined but had no effect; it is safe to try again.` };
  }
  return { status: 'done', message: 'Confirmed on chain.' };
}

// ---------------------------------------------------------------------------------------------------------------
// Settlement

async function requireSettlement(c: Chain) {
  if (process.env.ENABLE_X_INTENTS_SETTLE !== 'true') throw new ActionRefused('ENABLE_X_INTENTS_SETTLE is not true', 503);
  const gate = settleGate({
    enabled: process.env.ENABLE_X_INTENTS_SETTLE, networkId: activeArcNetworkId, chainId: arcChain.id,
    rpcChainId: await c.client.getChainId().catch(() => null), allowNetworks: process.env.X_INTENTS_ALLOW_PUBLISH_NETWORKS,
  });
  if (!gate.ok) throw new ActionRefused(gate.reason, 503);
}

/** A published event or word-watch intent and its market: the only ones that can close early. */
async function manualMarket(c: Chain, id: unknown) {
  if (typeof id !== 'string' || !isIntentId(id)) throw new ActionRefused('Invalid intent id', 400);
  const intent = await getIntent(arcChain.id, id);
  if (!intent) throw new ActionRefused('Intent not found');
  const kind = settleKindGate(intent.kind);
  if (!kind.ok) throw new ActionRefused(kind.reason, 400);
  if (intent.status !== 'published' || !intent.publishedMarketId) throw new ActionRefused('The intent is not published on chain');
  return { intent, marketId: intent.publishedMarketId, market: await marketOf(c, intent.publishedMarketId) };
}

/** The question and the rule as they are committed on chain, for every kind of market. */
async function readTerms(c: Chain, market: Address): Promise<{ question: string; rule: string }> {
  const text = (v: unknown, missing: string) => (typeof v === 'string' && v.trim() ? v.trim() : missing);
  const terms = await (c.client.readContract({ address: market, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'ancillaryData' as 'marketState' }) as Promise<unknown>)
    .then((data) => JSON.parse(hexToString(data as Hash)) as { question?: unknown; resolutionCriteria?: unknown }).catch(() => null);
  return { question: text(terms?.question, 'The question could not be read'), rule: text(terms?.resolutionCriteria, 'The rule could not be read: check the market page') };
}

async function readSnapshot(c: Chain, market: Address) {
  const read = (functionName: string) => c.client.readContract({
    address: market, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: functionName as 'marketState',
  }) as Promise<unknown>;
  const [marketState, closeTime, tradingCutoff, closedEarlyAt, oracleState, outcome, voidAfter, liveness, proposerBond, requestKey, adapter, block] =
    await Promise.all([
      read('marketState'), read('closeTime'), read('tradingCutoff'), read('closedEarlyAt'), read('oracleState'), read('outcome'),
      read('voidAfter'), read('liveness'), read('proposerBond'), read('oracleRequestKey'), read('oracleAdapter'),
      c.client.getBlock().catch(() => null),
    ]);
  const oracle = adapter as Address;
  let requestState: number | null = null;
  let requestLiveness: bigint | null = null;
  let requestProposedAt: bigint | null = null;
  let requestPrice: bigint | null = null;
  if (!/^0x0{64}$/.test(String(requestKey))) {
    const r = await c.client.readContract({
      address: oracle, abi: SETTLEMENT_ORACLE_V2_1_ABI, functionName: 'getRequest', args: [requestKey as Hash],
    }) as { state: number; liveness: bigint; proposedAt: bigint; proposedPrice: bigint };
    requestState = Number(r.state);
    requestLiveness = BigInt(r.liveness);
    requestProposedAt = BigInt(r.proposedAt);
    requestPrice = BigInt(r.proposedPrice);
  }
  const proposer = await c.client.readContract({ address: oracle, abi: SETTLEMENT_ORACLE_V2_1_ABI, functionName: 'proposer' })
    .catch(() => null) as Address | null;
  const snapshot: MarketSnapshot = {
    // Chain time when readable, so a skewed server clock cannot decide eligibility.
    nowSec: block ? BigInt((block as { timestamp: bigint }).timestamp) : BigInt(Math.floor(Date.now() / 1000)),
    marketState: Number(marketState), closeTime: BigInt(closeTime as bigint), tradingCutoff: BigInt(tradingCutoff as bigint),
    closedEarlyAt: BigInt(closedEarlyAt as bigint), oracleState: Number(oracleState), outcome: Number(outcome),
    voidAfter: BigInt(voidAfter as bigint), liveness: BigInt(liveness as bigint), proposerBond: BigInt(proposerBond as bigint),
    requestKey: requestKey as Hash, requestState, requestLiveness, requestProposedAt, requestPrice,
  };
  return { snapshot, oracle, proposer };
}

const RESULT_TEXT: Record<ProposeChoice, string> = { YES: 'YES', NO: 'NO', VOID: 'Void: refund both sides' };

const settleTarget = (p: Payload) => `market:${String(p.marketId).toLowerCase()}`;

/** The factory batch calls differ only in the check, the function and how the market is named. */
function batchHandler(options: {
  functionName: BatchCall;
  label: string;
  /** A `result` becomes part of what the passkey signs. */
  check: (s: MarketSnapshot) => { ok: true; result?: ProposeChoice } | Refusal;
  find: (c: Chain, input: Payload) => Promise<{ ref: Payload; title: string; marketId: string; market: Address }>;
}): ActionHandler {
  const load = async (network: NetworkId, input: Payload) => {
    const c = connect();
    await requireSettlement(c);
    const { ref, title, marketId, market } = await options.find(c, input);
    const { snapshot } = await readSnapshot(c, market);
    const eligible = options.check(snapshot);
    if (!eligible.ok) throw new ActionRefused(eligible.reason);
    await requireRole(c, 'RESOLUTION_OPERATOR_ROLE', (await signerFor(network, 'resolver', c)).address, 'The operator wallet does not have the resolution operator role');
    const payload = { ...ref, marketId, market, ...(eligible.result ? { result: eligible.result } : {}) };
    const summary: [string, string][] = [
      [options.label, title], ...(eligible.result ? [['Final result', RESULT_TEXT[eligible.result]] as [string, string]] : []), ['Market', market], ['State now', PHASE_LABEL[marketPhase(snapshot)]], ['Closes', at(snapshot.closeTime)], ['Voids after', at(snapshot.voidAfter)],
    ];
    return { c, payload, summary, market };
  };
  return {
    waits: false,
    async prepare(network, input) {
      const { payload, summary } = await load(network, input);
      return { payload, summary };
    },
    target: settleTarget,
    async run(network, payload, sent) {
      const { c, payload: current, market } = await load(network, payload);
      assertUnchanged(payload, current, 'The market');
      return send(network, 'resolver', c, { address: c.factory, abi: ARCSIGNAL_FACTORY_V2_1_ABI, functionName: options.functionName, args: [[market]] }, sent, market);
    },
  };
}

const byIntent = async (c: Chain, input: Payload) => {
  const { intent, marketId, market } = await manualMarket(c, input.id);
  return { ref: { id: intent.id }, title: intent.question, marketId, market };
};
const byMarket = async (c: Chain, input: Payload) => {
  const market = await marketOf(c, input.marketId);
  return { ref: {}, title: (await readTerms(c, market)).question, marketId: String(input.marketId), market };
};

type Evidence = { url: string; archiveUrl: string | null; archiveHash: string | null; note: string | null };

function httpsUrl(value: unknown, name: string): string {
  let url: URL | null = null;
  try { url = typeof value === 'string' && value.length <= 500 ? new URL(value.trim()) : null; } catch { /* refused below */ }
  if (!url || url.protocol !== 'https:' || url.username || url.password) throw new ActionRefused(`${name} must be an https link`, 400);
  return url.toString();
}

/** What the owner relied on. It is recorded with the proposal and never fetched by the server. */
export function parseEvidence(network: NetworkId, value: unknown): Evidence {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const given = (v: unknown) => typeof v === 'string' && v.trim() !== '';
  const archiveHash = given(raw.archiveHash) ? String(raw.archiveHash).trim().toLowerCase().replace(/^0x/, '') : null;
  if (archiveHash && !/^[0-9a-f]{64}$/.test(archiveHash)) throw new ActionRefused('The archive hash must be a SHA-256 (64 hex characters)', 400);
  const note = given(raw.note) ? String(raw.note).trim() : null;
  if (note && note.length > 1000) throw new ActionRefused('The note is longer than 1000 characters', 400);
  const evidence = {
    url: httpsUrl(raw.url, 'The evidence source'), archiveUrl: given(raw.archiveUrl) ? httpsUrl(raw.archiveUrl, 'The archived copy') : null, archiveHash, note,
  };
  if (network === 'mainnet' && (!evidence.archiveUrl || !evidence.archiveHash)) {
    throw new ActionRefused('A mainnet proposal needs an archived copy of the source and its SHA-256', 400);
  }
  return evidence;
}

const usd = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 8 })}`;

/**
 * Two ways to a result. `fromPrice`: the closing price decides, and nothing from the browser is used. By hand: the owner's
 * result and source, which may not contradict a closing price that can be read.
 */
async function loadProposal(network: NetworkId, input: Payload) {
  const fromPrice = input.fromPrice === true;
  if (!fromPrice && !Object.hasOwn(RESULT_TEXT, String(input.result))) throw new ActionRefused('result must be YES, NO or VOID', 400);
  const given = fromPrice ? null : { result: input.result as ProposeChoice, evidence: parseEvidence(network, input.evidence) };
  const c = connect();
  await requireSettlement(c);
  const market = await marketOf(c, input.marketId);
  const marketId = String(input.marketId);
  const account = await signerFor(network, 'proposer', c);
  const [{ snapshot, oracle, proposer }, terms, balance] = await Promise.all([
    readSnapshot(c, market), readTerms(c, market),
    c.client.readContract({ address: ARC_USDC_ADDRESS, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] }) as Promise<bigint>,
  ]);
  const eligible = (choice: ProposeChoice) => proposeEligibility({ snapshot, choice, signer: account.address, proposer, balance });
  const early = eligible(given?.result ?? 'YES');
  if (!early.ok) throw new ActionRefused(early.reason);
  const closeTime = Number(snapshot.closeTime);
  const price = await priceResult(marketId, closeTime, Number(snapshot.nowSec));
  const answer = price?.decision.action === 'propose' ? price.decision.questionResult as 'YES' | 'NO' : null;
  if (fromPrice && !price) throw new ActionRefused('A price does not decide this market: choose the result and give its source', 400);
  if (fromPrice && !answer) throw new ActionRefused(`${price!.decision.reason}. If it stays that way, propose by hand with a source, or void.`);
  if (given && answer && given.result !== answer) throw new ActionRefused(`The closing price says ${answer} (${price!.decision.reason})`);
  const result = given?.result ?? answer!;
  const observation = fromPrice ? price!.observation : null;
  const evidence: Evidence = given?.evidence ?? { url: price!.sourceUrl, archiveUrl: null, archiveHash: null, note: null };
  const check = eligible(result);
  if (!check.ok) throw new ActionRefused(check.reason);
  return {
    c, oracle, snapshot, check, closeTime,
    payload: {
      marketId, market, requestKey: snapshot.requestKey, result, price: check.price.toString(), evidence, ...(fromPrice ? { fromPrice, observation } : {}),
    } as Payload,
    summary: [
      ['Propose', RESULT_TEXT[result]], ['Question', terms.question], ['Rule', terms.rule],
      ...(price ? [['Price at close', price.observation
        ? `${price.symbol} ${usd(price.observation.price)} on CoinGecko at ${at(BigInt(price.observation.observedAt))}, target ${usd(price.targetPrice)}`
        : price.decision.reason] as [string, string]] : []),
      [fromPrice ? 'Source' : 'Your evidence', evidence.url],
      ...(evidence.archiveUrl ? [['Archived copy', evidence.archiveUrl] as [string, string]] : []),
      ...(evidence.archiveHash ? [['Archive SHA-256', evidence.archiveHash] as [string, string]] : []),
      ['Market', market], ['Proposals accepted until', at(check.deadline)],
      // proposeOutcome moves no funds from the proposer; the on-chain bond is shown for the owner.
      ['Market bond', `${Number(check.bond) / 1e6} USDC${check.bondCovered ? '' : ' (more than the proposer wallet holds; proposing needs no bond)'}`],
    ] as [string, string][],
  };
}

const propose: ActionHandler = {
  waits: true,
  async prepare(network, input) {
    const { payload, summary } = await loadProposal(network, input);
    return { payload, summary };
  },
  target: settleTarget,
  async run(network, payload, sent) {
    const { c, oracle, snapshot, check, closeTime, payload: current } = await loadProposal(network, payload);
    // CoinGecko can correct a price a little after the fact. The answer must be the one signed; the exact price need not be.
    assertUnchanged(payload, payload.fromPrice ? { ...current, observation: payload.observation } : current, 'The market or its request');
    let txHash: string | null = null;
    const outcome = await send(network, 'proposer', c, {
      address: oracle, abi: SETTLEMENT_ORACLE_V2_1_ABI, functionName: 'proposeOutcome', args: [snapshot.requestKey, check.price],
    }, (hash) => { txHash = hash; return sent(hash); }, null);
    if (outcome.status === 'done' && payload.fromPrice) {
      // The proposal is on chain whatever happens here.
      await recordPriceProposal({
        marketId: String(payload.marketId), closeTime, observation: payload.observation as CryptoPriceObservation, result: payload.result as 'YES' | 'NO', txHash,
      }).catch((error) => console.error('The closing price could not be recorded:', short(error)));
    }
    return outcome;
  },
};

// ---------------------------------------------------------------------------------------------------------------
// Live states for the settlement queue

export type LiveState = { state: string; oracleState: string; /** When a proposal can be finalized, in seconds. */ disputeEndsAt: number | null };

/** What the chain says about each market now, by lower-case address. A market that cannot be read is left out. */
export async function readLiveStates(markets: string[]): Promise<Map<string, LiveState>> {
  const live = new Map<string, LiveState>();
  if (!markets.length) return live;
  const c = connect();
  const read = ['marketState', 'oracleState', 'oracleRequestKey', 'oracleAdapter'] as const;
  const results = await c.client.multicall({
    allowFailure: true,
    contracts: markets.flatMap((m) => read.map((functionName) => ({ address: m as Address, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName }))),
  });
  const proposed: { market: string; key: Hash; oracle: Address }[] = [];
  markets.forEach((m, i) => {
    const values = results.slice(i * read.length, (i + 1) * read.length);
    if (values.some((v) => v?.status !== 'success')) return;
    const [state, oracleState, key, oracle] = values.map((v) => v.result) as [number, number, Hash, Address];
    const market = m.toLowerCase();
    live.set(market, { state: v2MarketStateLabel(Number(state)), oracleState: v2OracleStateLabel(Number(oracleState)), disputeEndsAt: null });
    if (Number(oracleState) === 2) proposed.push({ market, key, oracle });
  });
  if (!proposed.length) return live;
  const requests = await c.client.multicall({
    allowFailure: true,
    contracts: proposed.map((p) => ({ address: p.oracle, abi: SETTLEMENT_ORACLE_V2_1_ABI, functionName: 'getRequest' as const, args: [p.key] as const })),
  });
  proposed.forEach((p, i) => {
    const r = requests[i];
    if (r?.status !== 'success') return;
    const { proposedAt, liveness } = r.result as unknown as { proposedAt: bigint; liveness: bigint };
    live.get(p.market)!.disputeEndsAt = Number(disputeEnd(BigInt(proposedAt), BigInt(liveness)));
  });
  return live;
}

// ---------------------------------------------------------------------------------------------------------------
// Pause controls (the guardian key)

const pause: ActionHandler = {
  waits: false,
  async prepare(network, input) {
    if (typeof input.paused !== 'boolean') throw new ActionRefused('paused must be true or false', 400);
    const c = connect();
    const one = input.marketId !== undefined && input.marketId !== null;
    const market = one ? await marketOf(c, input.marketId) : null;
    const account = await signerFor(network, 'guardian', c);
    await requireRole(c, 'PAUSER_ROLE', account.address, 'The guardian wallet does not have the pauser role');
    const now = Boolean(market ? await readFactory(c, 'marketExposurePaused', [market]) : await readFactory(c, 'globalExposurePaused'));
    if (now === input.paused) throw new ActionRefused(now ? 'Trading is already paused' : 'Trading is not paused');
    return {
      payload: { paused: input.paused, marketId: one ? String(input.marketId) : null, market },
      summary: [
        [input.paused ? 'Pause trading' : 'Resume trading', market ?? 'Every market'],
        ['Effect', input.paused
          ? `Buying, selling and adding liquidity stop${market ? '' : ', and no market can be created'}. Removing liquidity, redeeming pairs and claims keep working.`
          : 'Buying, selling and adding liquidity work again.'],
      ],
    };
  },
  // Never blocked by another waiting or stuck action: stopping trading must always be possible.
  target: () => null,
  async run(network, payload, sent) {
    const { payload: current } = await pause.prepare(network, payload);
    assertUnchanged(payload, current, 'The pause state');
    const c = connect();
    const call = payload.market
      ? { functionName: 'setMarketExposurePaused', args: [payload.market, payload.paused] }
      : { functionName: 'setGlobalExposurePaused', args: [payload.paused] };
    return send(network, 'guardian', c, { address: c.factory, abi: ARCSIGNAL_FACTORY_V2_1_ABI, ...call }, sent, null);
  },
};

export type PauseState = { global: boolean | null; markets: Map<string, boolean | null> };

/** Pause flags for the controls page. A read that fails is null, shown as unknown. */
export async function readPauseState(marketAddresses: string[]): Promise<PauseState> {
  const c = connect();
  const [global, flags] = await Promise.all([
    readFactory(c, 'globalExposurePaused').then(Boolean, () => null),
    marketAddresses.length ? c.client.multicall({
      allowFailure: true,
      contracts: marketAddresses.map((m) => ({ address: c.factory, abi: ARCSIGNAL_FACTORY_V2_1_ABI, functionName: 'marketExposurePaused' as const, args: [m as Address] as const })),
    }).catch(() => []) : [],
  ]);
  return { global, markets: new Map(marketAddresses.map((m, i) => [m, flags[i]?.status === 'success' ? Boolean(flags[i].result) : null])) };
}

export const CHAIN_HANDLERS: Record<string, ActionHandler> = {
  'market.close': batchHandler({ functionName: 'batchCloseEarly', label: 'Close trading now', check: closeEligibility, find: byIntent }),
  'market.request': batchHandler({ functionName: 'batchRequestResolution', label: 'Request resolution', check: requestEligibility, find: byMarket }),
  'market.propose': propose,
  'market.settle': batchHandler({ functionName: 'batchSettleResolution', label: 'Finalize result', check: settleEligibility, find: byMarket }),
  'market.void': batchHandler({ functionName: 'batchVoidExpired', label: 'Void and refund both sides', check: voidEligibility, find: byMarket }),
  pause,
};
