/**
 * ArcSignal V2.1 configuration (rebuild plan Phase 4). V2.1 runs next to V2: V2 markets keep their flow, and V2.1 is
 * used only when NEXT_PUBLIC_ENABLE_V2_1=true and the V2.1 factory, router and deployment block are all set.
 * ABIs are generated from the Foundry build: see contracts-v2_1-abis.ts.
 */
export * from './contracts-v2_1-abis';

const addressPattern = /^0x[0-9a-fA-F]{40}$/;
const optionalAddress = (value: string | undefined): `0x${string}` | null =>
  value && addressPattern.test(value) ? value as `0x${string}` : null;

export const ARCSIGNAL_V2_1_FACTORY_ADDRESS = optionalAddress(process.env.NEXT_PUBLIC_ARCSIGNAL_V2_1_FACTORY_ADDRESS);
export const ARCSIGNAL_V2_1_ROUTER_ADDRESS = optionalAddress(process.env.NEXT_PUBLIC_ARCSIGNAL_V2_1_ROUTER_ADDRESS);
export const ARCSIGNAL_V2_1_DEPLOYMENT_BLOCK = (() => {
  const value = process.env.NEXT_PUBLIC_ARCSIGNAL_V2_1_DEPLOYMENT_BLOCK;
  return value && /^\d+$/.test(value) ? BigInt(value) : null;
})();

export const ARCSIGNAL_V2_1_ENABLED = process.env.NEXT_PUBLIC_ENABLE_V2_1 === 'true'
  && ARCSIGNAL_V2_1_FACTORY_ADDRESS !== null
  && ARCSIGNAL_V2_1_ROUTER_ADDRESS !== null
  && ARCSIGNAL_V2_1_DEPLOYMENT_BLOCK !== null;

/** V2.1 markets always have a trading cutoff; V2 markets have none (markets_v2.trading_cutoff is null). */
export function isV2_1Market(market: { tradingCutoff?: number | null }): boolean {
  return typeof market.tradingCutoff === 'number' && market.tradingCutoff > 0;
}

/**
 * Trading stops this long before close: crypto price markets 15 min, mirrored venue markets 60 min, X Intent event
 * markets 60 min. Must stay inside ArcSignalFactoryV2_1 MIN_TRADING_CUTOFF (5 min) .. MAX_TRADING_CUTOFF (24 h).
 */
export const V2_1_TRADING_CUTOFF_SECONDS = { crypto: 900n, mirrored: 3_600n, event: 3_600n } as const;
/** Must match ArcSignalFactoryV2_1.ARBITRATION_WINDOW. */
export const V2_1_ARBITRATION_WINDOW_SECONDS = 172_800n;
export const V2_1_VOID_GRACE_SECONDS = 7_200n;
/**
 * How long after close a result can still be proposed (review I2: a proposal must leave liveness + 48 h before
 * voidAfter). Crypto: the keeper proposes minutes after close. Mirrored: the venue may take days to resolve.
 * Event (X Intents): the named official source may publish late, so 7 days.
 */
export const V2_1_PROPOSAL_WINDOW_SECONDS = { crypto: 21_600n, mirrored: 1_209_600n, event: 604_800n } as const;
/** Event markets under oracle policy 2 version 1 (V3, and V2.1 markets made before 2026-12-25): 24 h liveness. */
export const V2_1_EVENT_LIVENESS_SECONDS = 86_400n;
/**
 * Oracle policies registered by script/DeployArcSignalV2_1.s.sol: 1 for crypto and mirrored markets, 2 for X Intent
 * event markets (24 h minimum liveness, 50 USDC minimum proposer bond, same settlement oracle).
 */
export const V2_1_ORACLE_POLICY = {
  crypto: { id: 1, version: 1 },
  event: { id: 2, version: 1, minBond: 50_000_000n },
} as const;

/**
 * New V2.1 event markets on testnet (owner's decision, 2026-12-25): policy 2 version 2, 6 h to dispute, so a result can be
 * final within a day. Registered on Arc testnet that day; rules at /oracle-rules-event-v2.json. V3 stays on version 1.
 */
export const V2_1_NEW_EVENT_POLICY = { version: 2, livenessSeconds: 21_600n } as const;

export type V2_1MarketKind = keyof typeof V2_1_TRADING_CUTOFF_SECONDS;

export function v2_1Timing(input: { closeTime: bigint; liveness: bigint; kind: V2_1MarketKind }) {
  return {
    tradingCutoff: V2_1_TRADING_CUTOFF_SECONDS[input.kind],
    voidAfter: input.closeTime + V2_1_PROPOSAL_WINDOW_SECONDS[input.kind] + input.liveness
      + V2_1_ARBITRATION_WINDOW_SECONDS + V2_1_VOID_GRACE_SECONDS,
  };
}
