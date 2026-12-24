import { NextResponse } from 'next/server';
import { getNetwork } from '@/lib/networks';
import { createPublicClient, createWalletClient, http, type Address, type Hash } from 'viem';
import { authorizeCronRequest, cronSigner } from '@/lib/cron-auth';
import { arcChain } from '@/lib/contracts';
import { resolveArcRpcUrl } from '@/lib/arc-network';
import { fetchFreshCryptoPrices } from '@/lib/coingecko';
import { fetchFixtureById } from '@/lib/apifootball';
import { parseCryptoOracleSpec, parseFootballOracleSpec, type CryptoPriceObservation } from '@/lib/oracle-policy';
import { MARKET_SETTLEMENT_ABI, SETTLEMENT_ORACLE_V2_ABI } from '@/lib/settlement-oracle-abi';
import {
  acceptObservation, decideCryptoProposal, decideExternalProposal, decideFootballProposal, decideXIntentProposal, isMirroredAnalysis,
  needsObservation,
  type ProposalDecision,
} from '@/lib/v2-settlement-keeper';
import {
  getCloseObservation, getCrossCheck, getExternalSettlementState, getV2SettlementMarkets, recordSettlementAttempt, storeCloseObservation, storeCrossCheck,
  type V2SettlementMarket,
} from '@/lib/v2-settlement-store';
import { fetchPythAtClose, readChainlinkOnArc, type CrossCheckObservation } from '@/lib/price-cross-check';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

const OBSERVE_AHEAD_SECONDS = 270;
const BUDGET_MS = 280_000;
const POLL_MS = 10_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls CoinGecko until it reports a price updated at or after close (inside the policy window). */
async function observeAtClose(symbol: string, closeTime: number, maxDelay: number, deadline: number): Promise<CryptoPriceObservation | null> {
  const wait = closeTime * 1000 + 3_000 - Date.now();
  if (wait > 0) {
    if (Date.now() + wait > deadline) return null;
    await sleep(wait);
  }
  while (Date.now() < deadline && Date.now() / 1000 - closeTime <= maxDelay) {
    const price = (await fetchFreshCryptoPrices().catch(() => [])).find((p) => p.symbol.toUpperCase() === symbol.toUpperCase());
    if (price && acceptObservation(price.price_observed_at, closeTime, maxDelay)) {
      return { provider: 'coingecko', symbol: symbol.toUpperCase(), price: price.current_price, observedAt: price.price_observed_at };
    }
    await sleep(POLL_MS);
  }
  return null;
}

/** ENABLE_PRICE_CROSS_CHECK: propose a crypto result only when a second source agrees (rebuild plan Phase 4). */
const crossCheckEnabled = () => process.env.ENABLE_PRICE_CROSS_CHECK === 'true';

type ArcReader = Parameters<typeof readChainlinkOnArc>[2];

/**
 * Second price at close (review I4): Pyth's latest price (polled until published inside the window) when
 * PYTH_API_KEY is set, then the Chainlink feed on Arc mainnet as the fallback, read only after close. Null when
 * neither has a price at close for the symbol.
 */
async function observeSecondary(symbol: string, closeTime: number, maxDelay: number, deadline: number, readContract: ArcReader): Promise<CrossCheckObservation | null> {
  while (Date.now() < deadline && Date.now() / 1000 < closeTime) await sleep(POLL_MS);
  if (process.env.PYTH_API_KEY?.trim()) {
    while (Date.now() < deadline && Date.now() / 1000 - closeTime <= maxDelay) {
      const observation = await fetchPythAtClose(symbol, closeTime, maxDelay).catch(() => null);
      if (observation) return observation;
      await sleep(POLL_MS);
    }
  }
  const now = Math.floor(Date.now() / 1000);
  return readChainlinkOnArc(symbol, arcChain.id, readContract, closeTime, maxDelay, now).catch(() => null);
}

/**
 * ENABLE_MIRRORED_AUTO_PROPOSAL (default off): propose a final venue result automatically; otherwise the operator does.
 * MIRRORED_MIN_RESULT_AGE_SECONDS (default 3600): how long the venue result must hold first (review C1).
 */
function mirroredOptions(now: number) {
  const age = Number(process.env.MIRRORED_MIN_RESULT_AGE_SECONDS ?? 3_600);
  return { now, minAgeSeconds: Number.isFinite(age) && age >= 0 ? age : 3_600, autoPropose: process.env.ENABLE_MIRRORED_AUTO_PROPOSAL === 'true' };
}

async function decide(market: V2SettlementMarket, now: number): Promise<{ decision: ProposalDecision; observation: CryptoPriceObservation | null }> {
  // X Intents: event and word_watch markets always go to the operator, who proposes from the named source (spec §7).
  // Checked first, so an event market never reaches the crypto parser. Price intents fall through to the crypto path.
  const xIntentDecision = decideXIntentProposal(market.analysisJson);
  if (xIntentDecision) return { decision: xIntentDecision, observation: null };
  // Mirrored venue markets: propose the result the venue recorded (rebuild plan Phase 4).
  if (isMirroredAnalysis(market.analysisJson)) {
    const settlement = await getExternalSettlementState(arcChain.id, market.marketId);
    return { decision: decideExternalProposal(settlement, mirroredOptions(now)), observation: null };
  }
  if (market.category === 'FOOTBALL') {
    const spec = parseFootballOracleSpec(market.analysisJson, market.closeTime);
    return { decision: decideFootballProposal(spec.fixtureId, await fetchFixtureById(spec.fixtureId)), observation: null };
  }
  const spec = parseCryptoOracleSpec(market.analysisJson, market.closeTime);
  const observation = await getCloseObservation(market.marketId);
  // A missing table (migration 013 not applied) reads as "no second source": manual review, never a proposal.
  const required = crossCheckEnabled();
  const secondary = required ? await getCrossCheck(market.marketId).catch(() => null) : null;
  return { decision: decideCryptoProposal(spec, observation, now, { required, secondary }), observation };
}

/**
 * V2 settlement job, every ~5 minutes:
 * 1. Observe the CoinGecko price right at each crypto market's close (waits for closes due soon).
 * 2. For markets whose result was requested (maintain-v2 does that), propose YES/NO with the
 *    resolver key, but only when the settlement rules say "resolve". Everything else is logged
 *    for manual review and never proposed. maintain-v2 settles after the dispute window.
 */
async function run(request: Request) {
  const authorization = authorizeCronRequest(request, { signing: true });
  if (!authorization.ok) return authorization.response;
  // V3 markets are in the same tables but follow their own rule, and only the owner console settles them.
  if (getNetwork(authorization.network).markets.version === 'v3') {
    return NextResponse.json({ skipped: true, reason: 'This network runs V3, which is settled from the owner console' });
  }
  if (process.env.ENABLE_V2_SETTLEMENT !== 'true') {
    return NextResponse.json({ skipped: true, reason: 'ENABLE_V2_SETTLEMENT is not true' });
  }
  // A dedicated proposer key is preferred; getSigner falls back to the resolver key.
  const transport = http(resolveArcRpcUrl(), { retryCount: 2, retryDelay: 250, timeout: 8_000 });
  const publicClient = createPublicClient({ chain: arcChain, transport });
  const signer = await cronSigner(authorization.network, 'proposer', publicClient);
  if (!signer.ok) return signer.response;
  const { account } = signer;
  const deadline = Date.now() + BUDGET_MS;
  try {
    const walletClient = createWalletClient({ chain: arcChain, transport, account });
    const markets = await getV2SettlementMarkets(arcChain.id);
    const observed: string[] = [];
    const results: { marketId: string; status: string; reason: string; txHash?: Hash }[] = [];

    // 1. Observe at close (crypto only), soonest close first.
    for (const market of markets.filter((m) => m.category !== 'FOOTBALL' && !isMirroredAnalysis(m.analysisJson)
      && !decideXIntentProposal(m.analysisJson))) {
      const now = Math.floor(Date.now() / 1000);
      let spec;
      try { spec = parseCryptoOracleSpec(market.analysisJson, market.closeTime); } catch { continue; }
      if (!needsObservation(market.closeTime, now, OBSERVE_AHEAD_SECONDS, spec.maxObservationDelaySeconds)) continue;
      if (!(await getCloseObservation(market.marketId))) {
        const observation = await observeAtClose(spec.symbol, market.closeTime, spec.maxObservationDelaySeconds, deadline);
        if (observation && await storeCloseObservation(market.marketId, market.closeTime, observation)) observed.push(market.marketId);
      }
      if (crossCheckEnabled() && !(await getCrossCheck(market.marketId).catch(() => null))) {
        const secondary = await observeSecondary(spec.symbol, market.closeTime, spec.maxObservationDelaySeconds, deadline,
          publicClient.readContract as unknown as ArcReader);
        if (secondary) await storeCrossCheck(market.marketId, market.closeTime, secondary).catch(() => false);
      }
    }

    // 2. Propose for requested markets.
    for (const market of markets.filter((m) => m.oracleState === 'REQUESTED')) {
      if (Date.now() > deadline) break;
      const now = Math.floor(Date.now() / 1000);
      try {
        const adapter = await publicClient.readContract({ address: market.marketAddress, abi: MARKET_SETTLEMENT_ABI, functionName: 'oracleAdapter' }) as Address;
        const proposer = await publicClient.readContract({ address: adapter, abi: SETTLEMENT_ORACLE_V2_ABI, functionName: 'proposer' }).catch(() => null);
        if (!proposer) { results.push({ marketId: market.marketId, status: 'skipped', reason: 'market oracle is not a settlement oracle' }); continue; }
        if (String(proposer).toLowerCase() !== account.address.toLowerCase()) {
          results.push({ marketId: market.marketId, status: 'skipped', reason: 'configured key is not the oracle proposer' });
          continue;
        }
        const key = await publicClient.readContract({ address: market.marketAddress, abi: MARKET_SETTLEMENT_ABI, functionName: 'oracleRequestKey' }) as Hash;
        const onChain = await publicClient.readContract({ address: adapter, abi: SETTLEMENT_ORACLE_V2_ABI, functionName: 'getRequest', args: [key] }) as { state: number };
        if (Number(onChain.state) !== 1) { results.push({ marketId: market.marketId, status: 'skipped', reason: 'request is no longer waiting for a proposal' }); continue; }

        const { decision, observation } = await decide(market, now);
        if (decision.action !== 'propose') {
          if (decision.action === 'manual-review') await recordSettlementAttempt({ marketId: market.marketId, status: 'MANUAL_REVIEW', reason: decision.reason, observation });
          results.push({ marketId: market.marketId, status: decision.action, reason: decision.reason });
          continue;
        }
        const { request: simulated } = await publicClient.simulateContract({
          account, address: adapter, abi: SETTLEMENT_ORACLE_V2_ABI, functionName: 'proposeOutcome', args: [key, decision.price],
        });
        const txHash = await walletClient.writeContract(simulated);
        const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash, confirmations: 1, timeout: 30_000 });
        if (receipt.status !== 'success') throw new Error(`proposeOutcome reverted: ${txHash}`);
        await recordSettlementAttempt({ marketId: market.marketId, status: 'PROPOSED', reason: decision.reason, txHash, questionResult: decision.questionResult === 'UNDETERMINED' ? null : decision.questionResult, observation });
        results.push({ marketId: market.marketId, status: 'proposed', reason: `${decision.questionResult}: ${decision.reason}`, txHash });
      } catch (error) {
        const reason = error instanceof Error ? error.message.slice(0, 300) : String(error);
        await recordSettlementAttempt({ marketId: market.marketId, status: 'FAILED', reason }).catch(() => undefined);
        results.push({ marketId: market.marketId, status: 'failed', reason });
      }
    }
    return NextResponse.json({ markets: markets.length, observed, results });
  } catch (error) {
    console.error('V2 settlement job failed:', error);
    return NextResponse.json({ error: 'V2 settlement job failed', message: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

export async function GET(request: Request) { return run(request); }
export async function POST(request: Request) { return run(request); }
