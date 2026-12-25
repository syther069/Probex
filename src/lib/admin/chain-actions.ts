import {
  createPublicClient, createWalletClient, erc20Abi, hexToString, http, type Abi, type Address, type Chain as ViemChain, type Hash, type Hex, type PublicClient,
} from 'viem';
import { activeArcNetworkId, resolveArcRpcUrl } from '@/lib/arc-network';
import { arcChain } from '@/lib/contracts';
import { ARCSIGNAL_FACTORY_V2_1_ABI, ARCSIGNAL_MARKET_V2_1_ABI, SETTLEMENT_ORACLE_V2_1_ABI } from '@/lib/contracts-v2_1';
import { PROBEX_FACTORY_V3_ABI, PROBEX_MARKET_V3_ABI, PROBEX_SETTLEMENT_ORACLE_V3_ABI } from '@/lib/contracts-v3-abis';
import { commitmentHash, type ChainTerms } from '@/lib/market-terms';
import { getNetwork, type NetworkId } from '@/lib/networks';
import { serverRpcUrl } from '@/lib/networks-server';
import type { CryptoPriceObservation } from '@/lib/oracle-policy';
import { getSigner, SignerRefused, type SignerRole } from '@/lib/signer';
import { ARC_USDC_ADDRESS } from '@/lib/v2_1-trade';
import { creationTarget } from '@/lib/v2-creation-target';
import { v2MarketStateLabel, v2OracleStateLabel } from '@/lib/v2-indexer-helpers';
import { MARKET_STATE, REQUEST_STATE } from '@/lib/v3-chain';
import { marketTerms, priceAdvice, readPrices } from '@/lib/v3-settlement';
import { coinGeckoPage } from '@/lib/coingecko';
import { isIntentId } from '@/lib/x-intents-decide';
import { RECEIPT_TIMEOUT_MS } from '@/lib/x-intents-publish';
import {
  batchActionResult, CHOICE_PRICE, closeEligibility, disputeEnd, marketPhase, PHASE_LABEL, proposeEligibility, requestEligibility, settleEligibility,
  settleGate, settleKindGate, voidEligibility, withGasMargin, type MarketSnapshot, type ProposeChoice, type Refusal,
} from '@/lib/x-intents-settle';
import { getIntent } from '@/lib/x-intents-store';
import { ActionRefused, type ActionHandler, type Payload, type RunOutcome } from './action-types';
import { readOfficialResult, type OfficialReading } from './official-result';
import { keepClosingPrice, priceResult, recordPriceProposal } from './price-result';
import { assertUnchanged } from './queue-actions';
import { marketSource } from './settlement-queue';

/**
 * Console actions that send a transaction: close trading early, request resolution, propose a result, finalize it after
 * the dispute window, void an expired market, and pause or resume trading. Nothing settles by itself, so these cover every
 * V2.1 and V3 market. Each one reads the chain, checks who may call, simulates, then sends once.
 * Settlement stays behind ENABLE_X_INTENTS_SETTLE. On V2.1 the testnet-only guard (settleGate) applies too; on V3 the
 * network must be live. Pausing has no such gate: it must work whenever markets are live.
 */
const ZERO = /^0x0{40}$/i;
const BYTES32 = /^0x[0-9a-fA-F]{64}$/;
const short = (error: unknown) => (error instanceof Error ? ((error as { shortMessage?: string }).shortMessage ?? error.message) : String(error)).replace(/\s+/g, ' ').slice(0, 300);
const at = (seconds: bigint) => new Date(Number(seconds) * 1000).toISOString();

type Call = { address: Address; abi: unknown; functionName: string; args: unknown[] };
type Chain = {
  client: PublicClient; transport: ReturnType<typeof http>; chain: ViemChain; factory: Address; v3: boolean;
  abi: { factory: Abi; market: Abi; oracle: Abi };
};

/** The network's own market contracts. V3 is chosen by the network's market version, never by its name. */
function connect(network: NetworkId): Chain {
  const { chain, markets, name, status } = getNetwork(network);
  const open = (rpcUrl: string, viemChain: ViemChain) => {
    const transport = http(rpcUrl, { retryCount: 2, retryDelay: 250, timeout: 8_000 });
    // Reads made together travel as one request: a check of one market makes about 15, and Arc's public RPC limits requests.
    return { client: createPublicClient({ chain: viemChain, transport, batch: { multicall: true } }) as PublicClient, transport, chain: viemChain };
  };
  if (markets.version === 'v3') {
    if (status !== 'live') throw new ActionRefused(`${name} is in prelaunch; nothing can be sent`, 503);
    if (!markets.factory) throw new ActionRefused(`The ${name} market factory is not configured`, 503);
    return {
      ...open(serverRpcUrl(network), chain), factory: markets.factory, v3: true,
      abi: { factory: PROBEX_FACTORY_V3_ABI as Abi, market: PROBEX_MARKET_V3_ABI as Abi, oracle: PROBEX_SETTLEMENT_ORACLE_V3_ABI as Abi },
    };
  }
  const target = creationTarget();
  if (target?.generation !== 'v2.1') throw new ActionRefused('V2.1 is not the creation target', 503);
  return {
    ...open(resolveArcRpcUrl(), arcChain), factory: target.address, v3: false,
    abi: { factory: ARCSIGNAL_FACTORY_V2_1_ABI as Abi, market: ARCSIGNAL_MARKET_V2_1_ABI as Abi, oracle: SETTLEMENT_ORACLE_V2_1_ABI as Abi },
  };
}

const readFactory = (c: Chain, functionName: string, args: unknown[] = []) => c.client.readContract({
  address: c.factory, abi: c.abi.factory, functionName, args,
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

const NO_OPERATOR_ROLE = 'The operator wallet does not have the resolution operator role';

/** The market function each factory batch call runs. */
const MARKET_CALL = {
  batchCloseEarly: 'closeEarly', batchRequestResolution: 'requestResolution', batchSettleResolution: 'settleResolution', batchVoidExpired: 'voidExpiredMarket',
} as const;
type BatchCall = keyof typeof MARKET_CALL;

/**
 * Gas for the market's own call, made by the factory. The factory catches a failing market call, so its own estimate and
 * simulation succeed when that call runs out of gas or reverts: only this one shows what it needs, and that it works.
 */
const marketCallGas = (c: Chain, market: Address, call: Call): Promise<bigint> => c.client.estimateContractGas({
  account: c.factory, address: market, abi: c.abi.market, functionName: MARKET_CALL[call.functionName as BatchCall],
  // A batch takes one list per argument, and these batches hold one market.
  args: call.args.slice(1).map((list) => (list as unknown[])[0]),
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
    if (market) marketGas = await marketCallGas(c, market, call);
    ({ request: simulated } = await c.client.simulateContract({ account, ...call } as Parameters<PublicClient['simulateContract']>[0]));
  } catch (error) {
    throw new ActionRefused(`The transaction would revert: ${short(error)}`);
  }
  const gas = withGasMargin(marketGas + await c.client.estimateContractGas({ account, ...call } as Parameters<PublicClient['estimateContractGas']>[0]));
  const wallet = createWalletClient({ chain: c.chain, transport: c.transport, account });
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
  // On V3 `connect` already required the network to be live, and getSigner checks the RPC's chain before any signature.
  if (c.v3) return;
  const gate = settleGate({
    enabled: process.env.ENABLE_X_INTENTS_SETTLE, networkId: activeArcNetworkId, chainId: arcChain.id,
    rpcChainId: await c.client.getChainId().catch(() => null), allowNetworks: process.env.X_INTENTS_ALLOW_PUBLISH_NETWORKS,
  });
  if (!gate.ok) throw new ActionRefused(gate.reason, 503);
}

/** A published event or word-watch intent and its market: the only ones that can close early. */
async function manualMarket(c: Chain, id: unknown) {
  if (typeof id !== 'string' || !isIntentId(id)) throw new ActionRefused('Invalid intent id', 400);
  const intent = await getIntent(c.chain.id, id);
  if (!intent) throw new ActionRefused('Intent not found');
  const kind = settleKindGate(intent.kind);
  if (!kind.ok) throw new ActionRefused(kind.reason, 400);
  if (intent.status !== 'published' || !intent.publishedMarketId) throw new ActionRefused('The intent is not published on chain');
  return { intent, marketId: intent.publishedMarketId, market: await marketOf(c, intent.publishedMarketId) };
}

/** The question and the rule as they are committed on chain, for every kind of market. */
async function readTerms(c: Chain, market: Address): Promise<{ question: string; rule: string }> {
  const text = (v: unknown, missing: string) => (typeof v === 'string' && v.trim() ? v.trim() : missing);
  const terms = await (c.client.readContract({ address: market, abi: c.abi.market, functionName: 'ancillaryData' }) as Promise<unknown>)
    .then((data) => JSON.parse(hexToString(data as Hash)) as { question?: unknown; resolutionCriteria?: unknown }).catch(() => null);
  return { question: text(terms?.question, 'The question could not be read'), rule: text(terms?.resolutionCriteria, 'The rule could not be read: check the market page') };
}

async function readSnapshot(c: Chain, market: Address) {
  const read = (functionName: string) => c.client.readContract({
    address: market, abi: c.abi.market, functionName,
  }) as Promise<unknown>;
  const [marketState, closeTime, tradingCutoff, closedEarlyAt, oracleState, outcome, voidAfter, liveness, proposerBond, requestKey, adapter, block] =
    await Promise.all([
      read('marketState'), read('closeTime'), read('tradingCutoff'), read('closedEarlyAt'), read('oracleState'), read('outcome'),
      read('voidAfter'), read('liveness'), read('proposerBond'), read('oracleRequestKey'), read('oracleAdapter'),
      c.client.getBlock().catch(() => null),
    ]);
  const oracle = adapter as Address;
  const [request, proposer] = await Promise.all([
    /^0x0{64}$/.test(String(requestKey)) ? null : c.client.readContract({
      address: oracle, abi: c.abi.oracle, functionName: 'getRequest', args: [requestKey as Hash],
    }) as Promise<unknown> as Promise<{ state: number; liveness: bigint; proposedAt: bigint; proposedPrice: bigint }>,
    c.client.readContract({ address: oracle, abi: c.abi.oracle, functionName: 'proposer' }).catch(() => null) as Promise<Address | null>,
  ]);
  const snapshot: MarketSnapshot = {
    // Chain time when readable, so a skewed server clock cannot decide eligibility.
    nowSec: block ? BigInt((block as { timestamp: bigint }).timestamp) : BigInt(Math.floor(Date.now() / 1000)),
    marketState: Number(marketState), closeTime: BigInt(closeTime as bigint), tradingCutoff: BigInt(tradingCutoff as bigint),
    closedEarlyAt: BigInt(closedEarlyAt as bigint), oracleState: Number(oracleState), outcome: Number(outcome),
    voidAfter: BigInt(voidAfter as bigint), liveness: BigInt(liveness as bigint), proposerBond: BigInt(proposerBond as bigint),
    requestKey: requestKey as Hash, requestState: request && Number(request.state), requestLiveness: request && BigInt(request.liveness),
    requestProposedAt: request && BigInt(request.proposedAt), requestPrice: request && BigInt(request.proposedPrice),
  };
  return { snapshot, oracle, proposer };
}

const RESULT_TEXT: Record<ProposeChoice, string> = { YES: 'YES', NO: 'NO', VOID: 'Void: refund both sides' };

const settleTarget = (p: Payload) => `market:${String(p.marketId).toLowerCase()}`;

/** V3: the terms as the chain proves them, with the price rule of a price market. */
async function readTermsV3(c: Chain, network: NetworkId, market: Address, closeTime: bigint): Promise<ChainTerms> {
  const read = (functionName: string) => c.client.readContract({ address: market, abi: c.abi.market, functionName });
  const [ancillaryData, resolutionSourceHash] = await Promise.all([read('ancillaryData') as Promise<Hex>, read('resolutionSourceHash') as Promise<Hash>]);
  return marketTerms({ ancillaryData, resolutionSourceHash, closeTime: Number(closeTime) }, getNetwork(network).chainlinkFeeds);
}

type CloseReason = { text: string; url: string; hash: Hash };

/** V3: why trading stops before the close time. Its hash goes on chain; the text stays in the action record. */
export function parseCloseReason(marketId: string, value: unknown): CloseReason {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const text = typeof raw.text === 'string' ? raw.text.trim() : '';
  if (text.length < 10 || text.length > 500) throw new ActionRefused('Write why trading closes early, in 10 to 500 characters', 400);
  const url = httpsUrl(raw.url, 'The source of the early result');
  return { text, url, hash: commitmentHash({ marketId, reason: text, source: url }) };
}

/** Saves the CoinGecko price at close while it can still be read, and says whether it worked. Never fails the action. */
async function savedPriceNote(c: Chain, network: NetworkId, marketId: string, market: Address, closeTime: bigint): Promise<string> {
  try {
    const terms = await readTermsV3(c, network, market, closeTime);
    if (terms.kind !== 'price') return '';
    const { observation, missing } = await keepClosingPrice(marketId, terms.spec);
    return observation ? ` The CoinGecko price at close is saved: ${terms.spec.symbol} ${usd(observation.price)}.`
      : ` The CoinGecko price at close is not saved yet: ${missing}. Press "Propose from the closing prices" within a day of close to save it.`;
  } catch (error) {
    console.error('The closing price could not be saved:', short(error));
    return ' The CoinGecko price at close is not saved yet. Press "Propose from the closing prices" within a day of close to save it.';
  }
}

/** The factory batch calls differ only in the check, the function and how the market is named. */
function batchHandler(options: {
  functionName: BatchCall;
  label: string;
  /** A `result` becomes part of what the passkey signs. */
  check: (s: MarketSnapshot) => { ok: true; result?: ProposeChoice } | Refusal;
  find: (c: Chain, input: Payload) => Promise<{ ref: Payload; title: string; marketId: string; market: Address }>;
}): ActionHandler {
  const load = async (network: NetworkId, input: Payload) => {
    const c = connect(network);
    await requireSettlement(c);
    const { ref, title, marketId, market } = await options.find(c, input);
    const { snapshot } = await readSnapshot(c, market);
    const eligible = options.check(snapshot);
    if (!eligible.ok) throw new ActionRefused(eligible.reason);
    // V3: only a market created to allow it can close early, and the contract takes the hash of the reason.
    const reason = c.v3 && options.functionName === 'batchCloseEarly' ? parseCloseReason(marketId, input.reason) : null;
    if (reason && !await c.client.readContract({ address: market, abi: c.abi.market, functionName: 'allowsEarlyClose' })) {
      throw new ActionRefused('This market was created without early closing, so it closes at its close time');
    }
    await requireRole(c, 'RESOLUTION_OPERATOR_ROLE', (await signerFor(network, 'resolver', c)).address, NO_OPERATOR_ROLE);
    const payload = { ...ref, marketId, market, ...(eligible.result ? { result: eligible.result } : {}), ...(reason ? { reason } : {}) };
    const summary: [string, string][] = [
      [options.label, title], ...(eligible.result ? [['Final result', RESULT_TEXT[eligible.result]] as [string, string]] : []), ['Market', market], ['State now', PHASE_LABEL[marketPhase(snapshot)]], ['Closes', at(snapshot.closeTime)], ['Voids after', at(snapshot.voidAfter)],
      ...(reason ? [['Reason', reason.text], ['Source', reason.url], ['Reason hash on chain', reason.hash]] as [string, string][] : []),
    ];
    return { c, payload, summary, marketId, market, closeTime: snapshot.closeTime, args: reason ? [[market], [reason.hash]] : [[market]] };
  };
  return {
    waits: false,
    async prepare(network, input) {
      const { payload, summary } = await load(network, input);
      return { payload, summary };
    },
    target: settleTarget,
    async run(network, payload, sent) {
      const { c, payload: current, marketId, market, closeTime, args } = await load(network, payload);
      assertUnchanged(payload, current, 'The market');
      const outcome = await send(network, 'resolver', c, { address: c.factory, abi: c.abi.factory, functionName: options.functionName, args }, sent, market);
      if (!c.v3 || options.functionName !== 'batchRequestResolution' || outcome.status !== 'done') return outcome;
      return { ...outcome, message: `${outcome.message}${await savedPriceNote(c, network, marketId, market, closeTime)}` };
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

/** What the closing price says about a price market. */
type PriceView = {
  /** The result the price decides by itself, or null when `reason` says why it cannot. */
  answer: 'YES' | 'NO' | null;
  reason: string;
  /** What to do when there is no answer. */
  advice: string;
  /** Why the owner may not propose this by hand, or null. */
  refuses: (choice: ProposeChoice) => string | null;
  sourceUrl: string;
  observation: CryptoPriceObservation | null;
  lines: [string, string][];
};

/** V2.1: the CoinGecko price at close, confirmed by Coinbase. */
async function priceViewV2_1(marketId: string, snapshot: MarketSnapshot): Promise<PriceView | null> {
  const price = await priceResult(marketId, Number(snapshot.closeTime), Number(snapshot.nowSec));
  if (!price) return null;
  const { decision, observation, second, stated, sourceUrl } = price;
  const answer = decision.action === 'propose' ? decision.questionResult as 'YES' | 'NO' : null;
  return {
    answer, reason: decision.reason, advice: 'If it stays that way, propose by hand with a source, or void.', sourceUrl, observation,
    // The market names CoinGecko, so its price binds the owner even while the second source is missing or disagrees.
    refuses: (choice) => (stated && choice !== stated ? `The closing price says ${stated} (${decision.reason})` : null),
    lines: [
      ['Price at close', observation
        ? `${price.symbol} ${usd(observation.price)} on CoinGecko at ${at(BigInt(observation.observedAt))}, target ${usd(price.targetPrice)}` : decision.reason],
      ['Second price', second ? `${usd(second.price)} on Coinbase at ${at(BigInt(second.observedAt))}` : 'Coinbase was not read'],
    ],
  };
}

const choiceOf = (price: bigint) => (Object.keys(CHOICE_PRICE) as ProposeChoice[]).find((choice) => CHOICE_PRICE[choice] === price) ?? null;
const CHOICE_TEXT: Record<ProposeChoice, string> = { YES: 'YES', NO: 'NO', VOID: 'void' };

/**
 * V3: CoinGecko and Chainlink at close, through the shared rule (src/lib/price-rule.ts). The rule of the market comes from
 * the chain, so a changed database or website cannot decide a result.
 */
async function priceViewV3(c: Chain, network: NetworkId, marketId: string, market: Address, snapshot: MarketSnapshot): Promise<PriceView | null> {
  const terms = await readTermsV3(c, network, market, snapshot.closeTime);
  if (terms.kind === 'event') return null;
  if (terms.kind === 'unknown') throw new ActionRefused(`No result can be proposed: ${terms.reason}. The market can be voided after ${at(snapshot.voidAfter)}`);
  const { spec } = terms;
  const { observation, missing } = await keepClosingPrice(marketId, spec);
  const readings = await readPrices(c.client, getNetwork(network).chainlinkFeeds, spec, observation)
    .catch((error) => { throw new ActionRefused(`The Chainlink prices could not be read: ${short(error)}`, 503); });
  const { decision, allowed, reason } = priceAdvice(readings, Number(snapshot.nowSec));
  const advice = allowed.length ? `By hand you can propose ${allowed.map((a) => CHOICE_TEXT[a]).join(' or ')}.` : 'Nothing can be proposed yet.';
  const line = (r: { price: number; updatedAt: number } | null) => (r ? `${usd(r.price)} at ${at(BigInt(r.updatedAt))}` : 'none yet');
  return {
    answer: decision.action === 'propose' ? decision.result : null, reason: decision.reason, advice, sourceUrl: coinGeckoPage(spec.symbol), observation,
    refuses: (choice) => (allowed.includes(choice) ? null : `${advice} ${reason[0].toUpperCase()}${reason.slice(1)}.`),
    lines: [
      ['Target', `${spec.symbol} at or above ${usd(spec.targetPrice)}`],
      ['CoinGecko at close', observation ? line({ price: observation.price, updatedAt: observation.observedAt }) : missing],
      ['Chainlink before close', line(readings.before)], ['Chainlink after close', line(readings.after)],
    ],
  };
}

/** What the official source of an event says, by the rule on chain. The website's database only names the institution. */
async function sourceView(network: NetworkId, marketId: string, terms: { question: string; rule: string }): Promise<OfficialReading | null> {
  const source = await marketSource(network, marketId);
  return source && readOfficialResult({ ...source, ...terms });
}

/** Stands in for the request that `market.result` sends first, so the proposal is checked before anything is sent. */
const asRequested = (s: MarketSnapshot): MarketSnapshot => ({ ...s, oracleState: 1, requestState: 1, requestKey: `0x${'f'.repeat(64)}`, requestLiveness: s.liveness });

/**
 * Three ways to a result. `fromPrice`: the closing price decides. `fromSource` (market.result only): the official page
 * decides. Neither uses anything else from the browser. By hand: the owner's result and source, which may not contradict a
 * closing price that can be read. With `withRequest` a market that was not requested yet is accepted too.
 */
async function loadProposal(network: NetworkId, input: Payload, withRequest = false) {
  const fromPrice = input.fromPrice === true;
  const fromSource = withRequest && !fromPrice && input.fromSource === true;
  const byHand = !fromPrice && !fromSource;
  if (byHand && !Object.hasOwn(RESULT_TEXT, String(input.result))) throw new ActionRefused('result must be YES, NO or VOID', 400);
  const given = byHand ? { result: input.result as ProposeChoice, evidence: parseEvidence(network, input.evidence) } : null;
  const c = connect(network);
  if (withRequest && c.v3) throw new ActionRefused('On V3 the request and the proposal are two steps', 400);
  await requireSettlement(c);
  const market = await marketOf(c, input.marketId);
  const marketId = String(input.marketId);
  const account = await signerFor(network, 'proposer', c);
  const [{ snapshot, oracle, proposer }, terms, balance] = await Promise.all([
    readSnapshot(c, market), readTerms(c, market),
    c.client.readContract({ address: ARC_USDC_ADDRESS, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] }) as Promise<bigint>,
  ]);
  const needsRequest = withRequest && snapshot.oracleState === 0;
  if (needsRequest) {
    const requestable = requestEligibility(snapshot);
    if (!requestable.ok) throw new ActionRefused(requestable.reason);
    await requireRole(c, 'RESOLUTION_OPERATOR_ROLE', (await signerFor(network, 'resolver', c)).address, NO_OPERATOR_ROLE);
  }
  const check = (choice: ProposeChoice, s: MarketSnapshot) => proposeEligibility({ snapshot: s, choice, signer: account.address, proposer, balance });
  const planned = needsRequest ? asRequested(snapshot) : snapshot;
  const early = check(given?.result ?? 'YES', planned);
  if (!early.ok) throw new ActionRefused(early.reason);
  const closeTime = Number(snapshot.closeTime);
  const price = await (c.v3 ? priceViewV3(c, network, marketId, market, snapshot) : priceViewV2_1(marketId, snapshot));
  if (fromPrice && !price) throw new ActionRefused('A price does not decide this market: choose the result and give its source', 400);
  if (fromPrice && !price!.answer) throw new ActionRefused(`${price!.reason[0].toUpperCase()}${price!.reason.slice(1)}. ${price!.advice}`);
  const refused = given && price?.refuses(given.result);
  if (refused) throw new ActionRefused(refused);
  // By hand it is only shown for comparison, so a source that cannot be read stops nothing.
  const source = fromSource ? await sourceView(network, marketId, terms)
    .catch((error) => { throw new ActionRefused(`The official source could not be read: ${short(error)}. Try again, or choose the result by hand.`, 503); })
    : withRequest && !price ? await sourceView(network, marketId, terms).catch(() => null) : null;
  if (fromSource && !source) throw new ActionRefused('No fixed rule reads this market: choose the result and give its source', 400);
  if (fromSource && !source!.answer) throw new ActionRefused(`${source!.reason} Try again later, or choose the result by hand.`);
  const result = given?.result ?? (fromPrice ? price!.answer! : source!.answer!);
  const observation = fromPrice ? price!.observation : null;
  const evidence: Evidence = given?.evidence ?? {
    url: fromPrice ? price!.sourceUrl : source!.sourceUrl, archiveUrl: null, archiveHash: null, note: fromSource ? source!.value : c.v3 ? price!.reason : null,
  };
  const eligible = check(result, planned);
  if (!eligible.ok) throw new ActionRefused(eligible.reason);
  return {
    c, oracle, market, snapshot, check: eligible, closeTime, needsRequest,
    recheck: (s: MarketSnapshot) => check(result, s),
    payload: {
      marketId, market, requestKey: snapshot.requestKey, result, price: eligible.price.toString(), evidence,
      ...(fromPrice ? { fromPrice, observation } : {}), ...(fromSource ? { fromSource } : {}),
    } as Payload,
    summary: [
      ...(withRequest ? [['Steps', `${needsRequest ? 'Request resolution, then propose' : 'Propose'} ${result === 'VOID' ? 'void' : result}`] as [string, string]] : []),
      ['Propose', RESULT_TEXT[result]], ['Question', terms.question], ['Rule', terms.rule],
      ...(price?.lines ?? []),
      ...(source ? [['The official source says', source.answer ? `${source.answer}: ${source.value}` : source.reason] as [string, string]] : []),
      [byHand ? 'Your evidence' : 'Source', evidence.url],
      ...(evidence.archiveUrl ? [['Archived copy', evidence.archiveUrl] as [string, string]] : []),
      ...(evidence.archiveHash ? [['Archive SHA-256', evidence.archiveHash] as [string, string]] : []),
      ['Market', market], ['Proposals accepted until', at(eligible.deadline)],
      // proposeOutcome moves no funds from the proposer; the on-chain bond is shown for the owner.
      ['Market bond', `${Number(eligible.bond) / 1e6} USDC${eligible.bondCovered ? '' : ' (more than the proposer wallet holds; proposing needs no bond)'}`],
    ] as [string, string][],
  };
}

type Proposal = Pick<Awaited<ReturnType<typeof loadProposal>>, 'c' | 'oracle' | 'closeTime'>;

/** CoinGecko can correct a price a little after the fact. The answer must be the one signed; the exact price need not be. */
const assertSameProposal = (signed: Payload, current: Payload) => assertUnchanged(
  signed, signed.fromPrice ? { ...current, observation: signed.observation } : current, 'The market or its request');

/** Sends the proposal of a checked payload, and records the closing price it rests on. */
async function sendProposal(
  network: NetworkId, { c, oracle, closeTime }: Proposal, requestKey: Hash, price: bigint, payload: Payload, sent: (hash: string) => Promise<void>,
): Promise<RunOutcome> {
  let txHash: string | null = null;
  const outcome = await send(network, 'proposer', c, {
    address: oracle, abi: c.abi.oracle, functionName: 'proposeOutcome', args: [requestKey, price],
  }, (hash) => { txHash = hash; return sent(hash); }, null);
  if (outcome.status === 'done' && payload.fromPrice) {
    // The proposal is on chain whatever happens here.
    await recordPriceProposal({
      marketId: String(payload.marketId), closeTime, observation: payload.observation as CryptoPriceObservation, result: payload.result as 'YES' | 'NO', txHash,
    }).catch((error) => console.error('The closing price could not be recorded:', short(error)));
  }
  return outcome;
}

const propose: ActionHandler = {
  waits: true,
  async prepare(network, input) {
    const { payload, summary } = await loadProposal(network, input);
    return { payload, summary };
  },
  target: settleTarget,
  async run(network, payload, sent) {
    const proposal = await loadProposal(network, payload);
    assertSameProposal(payload, proposal.payload);
    return sendProposal(network, proposal, proposal.snapshot.requestKey, proposal.check.price, payload, sent);
  },
};

/** The market after its request was mined. The RPC can answer from a block earlier for a moment. */
async function readRequested(c: Chain, market: Address): Promise<MarketSnapshot> {
  for (let attempt = 0; ; attempt++) {
    const { snapshot } = await readSnapshot(c, market);
    if (snapshot.requestState !== null || attempt === 4) return snapshot;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

const windowText = (seconds: bigint) => `${Math.round(Number(seconds) / 3_600)} hours`;

/**
 * V2.1: from a closed market to a proposed result in one confirmation. Two transactions, and the second needs the key the
 * first one creates, so the passkey signs the market, the result and the evidence. Every check of the proposal is made
 * before the request is sent. If it stops in between, the report says so and the same button does the rest.
 */
const result: ActionHandler = {
  waits: true,
  async prepare(network, input) {
    const { payload, summary } = await loadProposal(network, input, true);
    return { payload, summary };
  },
  target: settleTarget,
  async run(network, payload, sent) {
    const proposal = await loadProposal(network, payload, true);
    assertSameProposal(payload, proposal.payload);
    const { c, market } = proposal;
    const final = `It can be finalized in ${windowText(proposal.snapshot.requestLiveness ?? proposal.snapshot.liveness)}, unless someone disputes it.`;
    if (!proposal.needsRequest) {
      const outcome = await sendProposal(network, proposal, proposal.snapshot.requestKey, proposal.check.price, payload, sent);
      return outcome.status === 'done' ? { ...outcome, message: `Proposed. ${final}` } : outcome;
    }
    let requestHash = '';
    const requested = await send(network, 'resolver', c, {
      address: c.factory, abi: c.abi.factory, functionName: 'batchRequestResolution', args: [[market]],
    }, (hash) => { requestHash = hash; return sent(hash); }, market);
    if (requested.status !== 'done') return { ...requested, message: `Step 1 of 2, the request: ${requested.message}` };
    let proposed = false;
    const halfway = (reason: string): RunOutcome => ({
      status: 'failed', message: `Resolution is requested (step 1 of 2), but no result was proposed: ${reason.replace(/[.\s]+$/, '')}. Press the button again to propose it.`,
    });
    try {
      const snapshot = await readRequested(c, market);
      const check = proposal.recheck(snapshot);
      if (!check.ok) return halfway(check.reason);
      const outcome = await sendProposal(network, proposal, snapshot.requestKey, check.price, payload, (hash) => { proposed = true; return sent(hash); });
      if (outcome.status === 'done') return { status: 'done', message: `Requested in ${requestHash} and proposed. ${final}` };
      return { ...outcome, message: `Step 2 of 2, the proposal: ${outcome.message}` };
    } catch (error) {
      // After the send the proposal may be out, whatever failed here.
      return proposed ? { status: 'unknown', message: `Step 2 of 2, the proposal, was sent but not followed to the end. Check the market. ${short(error)}` } : halfway(short(error));
    }
  },
};

/**
 * V3: a market was cancelled while a dispute was still open. This closes the request, so the arbiter can decide who gets
 * the bond; if the arbiter does not, the disputer can take it back 30 days later. Anyone may call it.
 */
const release: ActionHandler = {
  waits: false,
  async prepare(network, input) {
    const c = connect(network);
    if (!c.v3) throw new ActionRefused('Only V3 markets have this step', 400);
    await requireSettlement(c);
    const market = await marketOf(c, input.marketId);
    const [{ snapshot, oracle }, terms] = await Promise.all([readSnapshot(c, market), readTerms(c, market)]);
    if (snapshot.marketState !== MARKET_STATE.voided || snapshot.requestState !== REQUEST_STATE.disputed) {
      throw new ActionRefused('This is only for a cancelled market whose dispute was never decided');
    }
    return {
      payload: { marketId: String(input.marketId), market, oracle, requestKey: snapshot.requestKey },
      summary: [['Close the open dispute of', terms.question], ['Market', market],
        ['Effect', 'The arbiter can then decide who gets the bond. If nobody decides, the disputer can take it back after 30 days.']],
    };
  },
  target: settleTarget,
  async run(network, payload, sent) {
    const { payload: current } = await release.prepare(network, payload);
    assertUnchanged(payload, current, 'The market or its request');
    const c = connect(network);
    return send(network, 'resolver', c, { address: current.oracle as Address, abi: c.abi.oracle, functionName: 'closeVoided', args: [current.requestKey] }, sent, null);
  },
};

// ---------------------------------------------------------------------------------------------------------------
// Live states for the settlement queue

export type LiveState = {
  state: string; oracleState: string;
  /** When a proposal can be finalized, in seconds. */
  disputeEndsAt: number | null;
  proposed: ProposeChoice | null;
};

/** What the chain says about each market now, by lower-case address. A market that cannot be read is left out. */
export async function readLiveStates(network: NetworkId, markets: string[]): Promise<Map<string, LiveState>> {
  const live = new Map<string, LiveState>();
  if (!markets.length) return live;
  const c = connect(network);
  const read = ['marketState', 'oracleState', 'oracleRequestKey', 'oracleAdapter'] as const;
  const results = await c.client.multicall({
    allowFailure: true,
    contracts: markets.flatMap((m) => read.map((functionName) => ({ address: m as Address, abi: c.abi.market, functionName }))),
  });
  const proposed: { market: string; key: Hash; oracle: Address }[] = [];
  markets.forEach((m, i) => {
    const values = results.slice(i * read.length, (i + 1) * read.length);
    if (values.some((v) => v?.status !== 'success')) return;
    const [state, oracleState, key, oracle] = values.map((v) => v.result) as [number, number, Hash, Address];
    const market = m.toLowerCase();
    live.set(market, { state: v2MarketStateLabel(Number(state)), oracleState: v2OracleStateLabel(Number(oracleState)), disputeEndsAt: null, proposed: null });
    if (Number(oracleState) === 2) proposed.push({ market, key, oracle });
  });
  if (!proposed.length) return live;
  const requests = await c.client.multicall({
    allowFailure: true,
    contracts: proposed.map((p) => ({ address: p.oracle, abi: c.abi.oracle, functionName: 'getRequest', args: [p.key] })),
  });
  proposed.forEach((p, i) => {
    const r = requests[i];
    if (r?.status !== 'success') return;
    const { proposedAt, liveness, proposedPrice } = r.result as unknown as { proposedAt: bigint; liveness: bigint; proposedPrice: bigint };
    Object.assign(live.get(p.market)!, { disputeEndsAt: Number(disputeEnd(BigInt(proposedAt), BigInt(liveness))), proposed: choiceOf(proposedPrice) });
  });
  return live;
}

// ---------------------------------------------------------------------------------------------------------------
// Pause controls (the guardian key)

const pause: ActionHandler = {
  waits: false,
  async prepare(network, input) {
    if (typeof input.paused !== 'boolean') throw new ActionRefused('paused must be true or false', 400);
    const c = connect(network);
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
    const c = connect(network);
    const call = payload.market
      ? { functionName: 'setMarketExposurePaused', args: [payload.market, payload.paused] }
      : { functionName: 'setGlobalExposurePaused', args: [payload.paused] };
    return send(network, 'guardian', c, { address: c.factory, abi: c.abi.factory, ...call }, sent, null);
  },
};

export type PauseState = { global: boolean | null; markets: Map<string, boolean | null> };

/** Pause flags for the controls page. A read that fails is null, shown as unknown. */
export async function readPauseState(network: NetworkId, marketAddresses: string[]): Promise<PauseState> {
  const c = connect(network);
  const [global, flags] = await Promise.all([
    readFactory(c, 'globalExposurePaused').then(Boolean, () => null),
    marketAddresses.length ? c.client.multicall({
      allowFailure: true,
      contracts: marketAddresses.map((m) => ({ address: c.factory, abi: c.abi.factory, functionName: 'marketExposurePaused', args: [m as Address] })),
    }).catch(() => []) : [],
  ]);
  return { global, markets: new Map(marketAddresses.map((m, i) => [m, flags[i]?.status === 'success' ? Boolean(flags[i].result) : null])) };
}

export const CHAIN_HANDLERS: Record<string, ActionHandler> = {
  'market.close': batchHandler({ functionName: 'batchCloseEarly', label: 'Close trading now', check: closeEligibility, find: byIntent }),
  'market.request': batchHandler({ functionName: 'batchRequestResolution', label: 'Request resolution', check: requestEligibility, find: byMarket }),
  'market.propose': propose,
  'market.result': result,
  'market.settle': batchHandler({ functionName: 'batchSettleResolution', label: 'Finalize result', check: settleEligibility, find: byMarket }),
  'market.void': batchHandler({ functionName: 'batchVoidExpired', label: 'Void and refund both sides', check: voidEligibility, find: byMarket }),
  'market.release': release,
  pause,
};
