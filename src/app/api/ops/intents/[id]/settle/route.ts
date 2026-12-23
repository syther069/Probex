import { NextResponse } from 'next/server';
import { createPublicClient, createWalletClient, erc20Abi, http, type Address, type Hash } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { authorizeOpsRequest } from '@/lib/ops-auth';
import { activeArcNetworkId, resolveArcRpcUrl } from '@/lib/arc-network';
import { arcChain } from '@/lib/contracts';
import { ARCSIGNAL_FACTORY_V2_1_ABI, ARCSIGNAL_MARKET_V2_1_ABI, SETTLEMENT_ORACLE_V2_1_ABI } from '@/lib/contracts-v2_1';
import { creationTarget } from '@/lib/v2-creation-target';
import { getSigner, SignerRefused } from '@/lib/signer';
import { ARC_USDC_ADDRESS } from '@/lib/v2_1-trade';
import { RECEIPT_TIMEOUT_MS } from '@/lib/x-intents-publish';
import { getIntent } from '@/lib/x-intents-store';
import {
  availableActions, batchActionResult, closeEligibility, confirmationMatches, marketPhase, parseSettleBody, PHASE_LABEL, proposalDeadline,
  proposeEligibility, requestEligibility, settleGate, settleKindGate, SETTLE_GAS_RESERVE_UNITS, type MarketSnapshot,
  type SettleBody, withGasMargin,
} from '@/lib/x-intents-settle';
import { isIntentId } from '@/app/ops/intents/intent-view';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * Manual settlement of one published event or word_watch X Intent market (spec 2026-12-08, event-settle).
 * GET reads the live state; POST sends ONE of: close trading early, request resolution, propose the result.
 * Gate order: ops auth, ENABLE_X_INTENTS_SETTLE, intent id, body, testnet-only network guard (RPC chain id checked),
 * intent published and of a manual kind, then chain reads, typed confirmation, eligibility, simulation, send.
 */
type Ctx = { params: Promise<{ id: string }> };

const fail = (status: number, error: string, extra: Record<string, unknown> = {}) => NextResponse.json({ error, ...extra }, { status });
const short = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').slice(0, 300);
const ZERO = /^0x0{40}$/i;

/** The signing key for an action: proposals use the dedicated proposer key when set (like settle-v2), the rest the operator key. */
function signerKey(action: SettleBody['action'] | 'read'): `0x${string}` | null {
  const raw = action === 'propose' ? (process.env.SETTLEMENT_PROPOSER_PRIVATE_KEY?.trim() || process.env.RESOLVER_PRIVATE_KEY) : process.env.RESOLVER_PRIVATE_KEY;
  return raw && /^0x[0-9a-fA-F]{64}$/.test(raw) ? raw as `0x${string}` : null;
}

async function load(request: Request, params: Ctx['params'], method: 'GET' | 'POST') {
  const denied = authorizeOpsRequest(request);
  if (denied) return { response: denied };
  if (process.env.ENABLE_X_INTENTS_SETTLE !== 'true') return { response: fail(403, 'ENABLE_X_INTENTS_SETTLE is not true') };
  const { id } = await params;
  if (!isIntentId(id)) return { response: fail(400, 'Invalid intent id') };
  let body: SettleBody | null = null;
  if (method === 'POST') {
    const parsed = parseSettleBody(await request.json().catch(() => null));
    if (!parsed.ok) return { response: fail(400, parsed.error) };
    body = parsed.value;
  }

  const transport = http(resolveArcRpcUrl(), { retryCount: 2, retryDelay: 250, timeout: 8_000 });
  const publicClient = createPublicClient({ chain: arcChain, transport });
  const rpcChainId = await publicClient.getChainId().catch(() => null);
  const gate = settleGate({
    enabled: process.env.ENABLE_X_INTENTS_SETTLE, networkId: activeArcNetworkId, chainId: arcChain.id, rpcChainId,
    allowNetworks: process.env.X_INTENTS_ALLOW_PUBLISH_NETWORKS,
  });
  if (!gate.ok) return { response: fail(gate.status, gate.reason) };

  const intent = await getIntent(arcChain.id, id).catch(() => null);
  if (!intent) return { response: fail(404, 'Intent not found') };
  const kind = settleKindGate(intent.kind);
  if (!kind.ok) return { response: fail(kind.status, kind.reason) };
  if (intent.status !== 'published' || !intent.publishedMarketId) return { response: fail(409, 'The intent is not published on chain') };
  const target = creationTarget();
  if (target?.generation !== 'v2.1') return { response: fail(503, 'V2.1 is not the creation target') };

  // The market address comes from the factory, never from the client.
  const market = await publicClient.readContract({
    address: target.address, abi: ARCSIGNAL_FACTORY_V2_1_ABI, functionName: 'marketById', args: [intent.publishedMarketId as Hash],
  }).catch(() => null) as Address | null;
  if (!market || ZERO.test(market)) return { response: fail(409, 'The factory has no market for this intent') };
  return { id, body, publicClient, transport, intent, target, market };
}

type Loaded = Exclude<Awaited<ReturnType<typeof load>>, { response: NextResponse }>;

async function readSnapshot({ publicClient, market }: Pick<Loaded, 'publicClient' | 'market'>) {
  const read = <T extends string>(functionName: T) => publicClient.readContract({
    address: market, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: functionName as 'marketState',
  }) as Promise<unknown>;
  const [marketState, closeTime, tradingCutoff, closedEarlyAt, oracleState, outcome, voidAfter, liveness, proposerBond, requestKey, adapter, block] =
    await Promise.all([
      read('marketState'), read('closeTime'), read('tradingCutoff'), read('closedEarlyAt'), read('oracleState'), read('outcome'),
      read('voidAfter'), read('liveness'), read('proposerBond'), read('oracleRequestKey'), read('oracleAdapter'),
      publicClient.getBlock().catch(() => null),
    ]);
  const oracle = adapter as Address;
  let requestState: number | null = null;
  let requestLiveness: bigint | null = null;
  if (!/^0x0{64}$/.test(String(requestKey))) {
    const r = await publicClient.readContract({
      address: oracle, abi: SETTLEMENT_ORACLE_V2_1_ABI, functionName: 'getRequest', args: [requestKey as Hash],
    }) as { state: number; liveness: bigint };
    requestState = Number(r.state);
    requestLiveness = BigInt(r.liveness);
  }
  const proposer = await publicClient.readContract({ address: oracle, abi: SETTLEMENT_ORACLE_V2_1_ABI, functionName: 'proposer' })
    .catch(() => null) as Address | null;
  const snapshot: MarketSnapshot = {
    // Chain time when readable, so a skewed server clock cannot decide eligibility.
    nowSec: block ? BigInt((block as { timestamp: bigint }).timestamp) : BigInt(Math.floor(Date.now() / 1000)),
    marketState: Number(marketState), closeTime: BigInt(closeTime as bigint), tradingCutoff: BigInt(tradingCutoff as bigint),
    closedEarlyAt: BigInt(closedEarlyAt as bigint), oracleState: Number(oracleState), outcome: Number(outcome),
    voidAfter: BigInt(voidAfter as bigint), liveness: BigInt(liveness as bigint), proposerBond: BigInt(proposerBond as bigint),
    requestKey: requestKey as Hash, requestState, requestLiveness,
  };
  return { snapshot, oracle, proposer };
}

export async function GET(request: Request, { params }: Ctx) {
  try {
    const ctx = await load(request, params, 'GET');
    if ('response' in ctx) return ctx.response;
    const { snapshot: s, proposer } = await readSnapshot(ctx);
    const key = signerKey('propose');
    const signer = key ? privateKeyToAccount(key).address : null;
    const balance = signer
      ? await ctx.publicClient.readContract({ address: ARC_USDC_ADDRESS, abi: erc20Abi, functionName: 'balanceOf', args: [signer] }).catch(() => null) as bigint | null
      : null;
    const phase = marketPhase(s);
    return NextResponse.json({
      intentId: ctx.id, market: ctx.market, phase, label: PHASE_LABEL[phase], actions: availableActions(s),
      closeTime: Number(s.closeTime), tradingCutoffAt: Number(s.closeTime - s.tradingCutoff), closedEarlyAt: Number(s.closedEarlyAt),
      proposalDeadline: Number(proposalDeadline(s.voidAfter, s.requestLiveness ?? s.liveness)),
      proposerBond: s.proposerBond.toString(), balance: balance === null ? null : balance.toString(),
      gasReserve: SETTLE_GAS_RESERVE_UNITS.toString(), signer, isProposer: Boolean(signer && proposer && proposer.toLowerCase() === signer.toLowerCase()),
      source: { name: ctx.intent.sourceName, url: ctx.intent.sourceUrl },
    });
  } catch (error) {
    return fail(503, `Could not read the market: ${short(error)}`);
  }
}

export async function POST(request: Request, { params }: Ctx) {
  try {
    const ctx = await load(request, params, 'POST');
    if ('response' in ctx) return ctx.response;
    const { body, publicClient, transport, market, target } = ctx;
    if (!body) return fail(400, 'Body is required');
    if (!confirmationMatches(body.confirm, market)) return fail(400, `Confirmation does not match: type the market address ${market}`);

    // getSigner adds the mainnet plan RF4 refusals (compromised wallet, same key on both networks, wrong RPC chain).
    let account;
    try {
      account = await getSigner(activeArcNetworkId, body.action === 'propose' ? 'proposer' : 'resolver', publicClient);
    } catch (error) {
      if (error instanceof SignerRefused) return fail(503, error.message);
      throw error;
    }
    const walletClient = createWalletClient({ chain: arcChain, transport, account });
    const { snapshot, oracle, proposer } = await readSnapshot(ctx);
    const phase = marketPhase(snapshot);

    let call: { address: Address; abi: unknown; functionName: string; args: unknown[] };
    let info: Record<string, unknown> = {};
    if (body.action === 'propose') {
      const balance = await publicClient.readContract({ address: ARC_USDC_ADDRESS, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] }) as bigint;
      const check = proposeEligibility({ snapshot, choice: body.result!, signer: account.address, proposer, balance });
      if (!check.ok) return fail(409, check.reason, { phase });
      // proposeOutcome moves no funds from the proposer; the on-chain bond is reported for the operator.
      info = { result: body.result, price: check.price.toString(), proposerBond: check.bond.toString(), bondCovered: check.bondCovered };
      call = { address: oracle, abi: SETTLEMENT_ORACLE_V2_1_ABI, functionName: 'proposeOutcome', args: [snapshot.requestKey, check.price] };
    } else {
      const eligible = body.action === 'close' ? closeEligibility(snapshot) : requestEligibility(snapshot);
      if (!eligible.ok) return fail(409, eligible.reason, { phase });
      const role = await publicClient.readContract({ address: target.address, abi: ARCSIGNAL_FACTORY_V2_1_ABI, functionName: 'RESOLUTION_OPERATOR_ROLE' });
      const allowed = await publicClient.readContract({ address: target.address, abi: ARCSIGNAL_FACTORY_V2_1_ABI, functionName: 'hasRole', args: [role, account.address] });
      if (!allowed) return fail(503, 'The operator wallet does not have the resolution operator role');
      call = {
        address: target.address, abi: ARCSIGNAL_FACTORY_V2_1_ABI,
        functionName: body.action === 'close' ? 'batchCloseEarly' : 'batchRequestResolution', args: [[market]],
      };
    }

    // Simulate first: a revert here sends nothing.
    let simulated;
    try {
      ({ request: simulated } = await publicClient.simulateContract({ account, ...call } as Parameters<typeof publicClient.simulateContract>[0]));
    } catch (error) {
      const message = error instanceof Error ? ((error as { shortMessage?: string }).shortMessage ?? error.message) : String(error);
      return fail(409, `The transaction would revert: ${message.replace(/\s+/g, ' ').slice(0, 300)}`, { phase });
    }
    // A margin over the estimate: see withGasMargin (an estimate for a factory batch can starve the market call).
    const gas = withGasMargin(await publicClient.estimateContractGas({ account, ...call } as Parameters<typeof publicClient.estimateContractGas>[0]));
    const hash = await walletClient.writeContract({ ...(simulated as object), gas } as Parameters<typeof walletClient.writeContract>[0]);
    // Once a hash exists, a failed wait is "pending", never "failed": check the hash on the explorer.
    const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: 1, timeout: RECEIPT_TIMEOUT_MS }).catch(() => null);
    if (!receipt) return NextResponse.json({ status: 'pending', action: body.action, hash, market, ...info, message: 'Sent, but not confirmed yet. Check the hash on the explorer.' }, { status: 202 });
    if (receipt.status !== 'success') return fail(502, `The transaction reverted: ${hash}`, { status: 'reverted', hash });
    if (body.action !== 'propose') {
      const batch = batchActionResult(receipt.logs ?? [], target.address, market);
      if (!batch.ok) return fail(502, `${batch.reason}. Transaction ${hash} was mined but had no effect; it is safe to try again.`, { status: 'no-effect', hash });
    }
    return NextResponse.json({ status: 'confirmed', action: body.action, hash, market, ...info });
  } catch (error) {
    return fail(502, `Settlement action failed before anything was confirmed: ${short(error)}`);
  }
}
