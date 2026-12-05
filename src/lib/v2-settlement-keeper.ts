/**
 * Pure decisions for the V2 settlement job. Nothing here talks to the chain or the database.
 *
 * The job proposes a result only when the existing settlement rules say "resolve". Anything else
 * (too early, late or mismatched price data, a match not finished) becomes manual review and is
 * never proposed automatically.
 */
import { decideCryptoResolution, type CryptoOracleSpec, type CryptoPriceObservation } from '@/lib/oracle-policy';
import { ORACLE_NO_PRICE, ORACLE_UNDETERMINED_PRICE, ORACLE_YES_PRICE } from '@/lib/settlement-oracle-abi';
import { crossCheckOutcome, type CrossCheckObservation } from '@/lib/price-cross-check';

export type ProposalDecision =
  | { action: 'propose'; questionResult: 'YES' | 'NO' | 'UNDETERMINED'; price: bigint; reason: string }
  | { action: 'wait'; reason: string }
  | { action: 'manual-review'; reason: string };

export function toOraclePrice(questionResult: 'YES' | 'NO'): bigint {
  return questionResult === 'YES' ? ORACLE_YES_PRICE : ORACLE_NO_PRICE;
}

/**
 * `crossCheck.required` (ENABLE_PRICE_CROSS_CHECK): propose only when a second source (Pyth, else Chainlink on Arc)
 * gives the same answer within 1%. Otherwise the market goes to manual review with the reason.
 */
export function decideCryptoProposal(
  spec: CryptoOracleSpec,
  observation: CryptoPriceObservation | null,
  now: number,
  crossCheck: { required: boolean; secondary: CrossCheckObservation | null } = { required: false, secondary: null },
): ProposalDecision {
  if (!observation) {
    return now < spec.resolutionTimestamp
      ? { action: 'wait', reason: 'market has not closed yet' }
      : { action: 'manual-review', reason: 'no price was observed at close' };
  }
  const decision = decideCryptoResolution(spec, observation, now);
  if (decision.action === 'resolve') {
    if (crossCheck.required) {
      const check = crossCheckOutcome(spec, observation, crossCheck.secondary);
      if (!check.agree) return { action: 'manual-review', reason: check.reason };
      if (check.questionResult !== decision.questionResult) return { action: 'manual-review', reason: 'cross-check result differs' };
      return { action: 'propose', questionResult: decision.questionResult, price: toOraclePrice(decision.questionResult), reason: `${decision.reason}; ${check.reason}` };
    }
    return { action: 'propose', questionResult: decision.questionResult, price: toOraclePrice(decision.questionResult), reason: decision.reason };
  }
  return decision;
}

export type FixtureResult = { status: string; homeScore: number | null; awayScore: number | null } | null;

/** Only a finished match (FT) is proposed: home win = YES, draw or away win = NO. */
export function decideFootballProposal(fixtureId: number, fixture: FixtureResult): ProposalDecision {
  if (!fixture) return { action: 'manual-review', reason: `fixture ${fixtureId} not found` };
  if (fixture.status !== 'FT') {
    return ['NS', '1H', 'HT', '2H', 'ET', 'BT', 'P', 'LIVE'].includes(fixture.status)
      ? { action: 'wait', reason: `fixture ${fixtureId} is ${fixture.status}` }
      : { action: 'manual-review', reason: `fixture ${fixtureId} ended as ${fixture.status}, not a normal full time` };
  }
  if (fixture.homeScore === null || fixture.awayScore === null) return { action: 'manual-review', reason: 'final score missing' };
  const questionResult = fixture.homeScore > fixture.awayScore ? 'YES' : 'NO';
  return { action: 'propose', questionResult, price: toOraclePrice(questionResult), reason: `fixture ${fixtureId}: ${fixture.homeScore}-${fixture.awayScore}` };
}

/**
 * Which markets need a close-time price observation now: open markets closing within `aheadSeconds`
 * (the job waits for them) and markets that closed less than `maxDelaySeconds` ago without one.
 */
export function needsObservation(closeTime: number, now: number, aheadSeconds: number, maxDelaySeconds: number): boolean {
  return closeTime - now <= aheadSeconds && now - closeTime < maxDelaySeconds;
}

/** The first observation at or after close, inside the policy's window, or null. */
export function acceptObservation(observedAt: number, closeTime: number, maxDelaySeconds: number): boolean {
  return observedAt >= closeTime && observedAt - closeTime <= maxDelaySeconds;
}

export type ExternalSettlementState = {
  status: string;
  sourceOutcome: 'YES' | 'NO' | 'UNDETERMINED' | null;
  /** Unix seconds when the current status and outcome were first seen (kept while they stay the same). */
  observedAt: number | null;
} | null;

export type ExternalProposalOptions = {
  now: number;
  /** How long a final venue result must hold before it is proposed (a temporary state must not settle a market). */
  minAgeSeconds: number;
  /** ENABLE_MIRRORED_AUTO_PROPOSAL: off sends every final venue result to the operator. */
  autoPropose: boolean;
};

/**
 * Mirrored venue markets (rebuild plan Phase 4, review C1): propose the result the venue recorded once it has held for
 * `minAgeSeconds`. A venue that resolved to void is proposed as UNDETERMINED (refund both sides). An ambiguous venue
 * state is never voided automatically: it goes to the operator. The dispute window and the arbiter apply as usual.
 */
export function decideExternalProposal(settlement: ExternalSettlementState, options: ExternalProposalOptions): ProposalDecision {
  if (!settlement) return { action: 'manual-review', reason: 'no venue settlement record for this market' };
  if (settlement.status === 'SOURCE_AMBIGUOUS') return { action: 'manual-review', reason: 'the venue state is ambiguous: operator review' };
  if (settlement.status !== 'SOURCE_RESOLVED' || !settlement.sourceOutcome) {
    return { action: 'wait', reason: `venue settlement is ${settlement.status}` };
  }
  const age = settlement.observedAt === null ? -1 : options.now - settlement.observedAt;
  if (age < options.minAgeSeconds) return { action: 'wait', reason: `the venue result must hold for ${options.minAgeSeconds}s` };
  if (!options.autoPropose) return { action: 'manual-review', reason: `the venue resolved ${settlement.sourceOutcome}; mirrored auto-proposal is off` };
  if (settlement.sourceOutcome === 'YES') return { action: 'propose', questionResult: 'YES', price: ORACLE_YES_PRICE, reason: 'the venue resolved YES' };
  if (settlement.sourceOutcome === 'NO') return { action: 'propose', questionResult: 'NO', price: ORACLE_NO_PRICE, reason: 'the venue resolved NO' };
  return { action: 'propose', questionResult: 'UNDETERMINED', price: ORACLE_UNDETERMINED_PRICE, reason: 'the venue resolved void: refund both sides' };
}

const VENUES = new Set(['polymarket', 'kalshi', 'manifold']);

/** A market mirrored from a venue: new rows carry `source`, older ones an oracle provider that is a venue. */
export function isMirroredAnalysis(analysisJson: string): boolean {
  try {
    const a = JSON.parse(analysisJson) as { source?: unknown; oracle?: { provider?: unknown } };
    return VENUES.has(String(a.source ?? '')) || VENUES.has(String(a.oracle?.provider ?? ''));
  } catch {
    return false;
  }
}
