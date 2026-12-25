import type { Address } from 'viem';
import { ARCSIGNAL_FACTORY_V2_ABI, ARCSIGNAL_V2_ENABLED, ARCSIGNAL_V2_FACTORY_ADDRESS } from '@/lib/contracts-v2';
import {
  ARCSIGNAL_FACTORY_V2_1_ABI, ARCSIGNAL_V2_1_ENABLED, ARCSIGNAL_V2_1_FACTORY_ADDRESS, V2_1_NEW_EVENT_POLICY, v2_1Timing,
  type V2_1MarketKind,
} from '@/lib/contracts-v2_1';

/**
 * Where new markets are created (generate, promote-live-markets). V2.1 when NEXT_PUBLIC_ENABLE_V2_1 and its
 * addresses are set; otherwise V2 exactly as before. Rebuild plan Phase 4.
 */
export type CreationTarget = {
  generation: 'v2' | 'v2.1';
  address: Address;
  /** Typed as the V2 ABI for viem; at runtime it is the generation's own ABI (V2.1 adds tradingCutoff). */
  abi: typeof ARCSIGNAL_FACTORY_V2_ABI;
  createdEvent: 'MarketCreatedV2' | 'MarketCreatedV2_1';
  /**
   * `kind: 'event'` is for X Intent markets (V2.1 only; oracle policy 2). `options.liveness` overrides the default
   * liveness for the kind (V2.1: 2 h crypto and mirrored, 6 h event); it must stay inside the oracle policy's bounds.
   */
  timing: (closeTime: bigint, kind: V2_1MarketKind, options?: { liveness?: bigint }) => {
    liveness: bigint;
    voidAfter: bigint;
    extraParams: { tradingCutoff?: bigint };
  };
};

const V2_LIVENESS_SECONDS = 3_600n;
const V2_VOID_GRACE_SECONDS = 7_200n;
/** V2.1 markets hold real money: 2 h liveness (the V2.1 mainnet minimum). */
const V2_1_LIVENESS_SECONDS = 7_200n;

export function creationTarget(): CreationTarget | null {
  if (ARCSIGNAL_V2_1_ENABLED && ARCSIGNAL_V2_1_FACTORY_ADDRESS) {
    return {
      generation: 'v2.1',
      address: ARCSIGNAL_V2_1_FACTORY_ADDRESS,
      abi: ARCSIGNAL_FACTORY_V2_1_ABI as unknown as typeof ARCSIGNAL_FACTORY_V2_ABI,
      createdEvent: 'MarketCreatedV2_1',
      timing: (closeTime, kind, options) => {
        const liveness = options?.liveness ?? (kind === 'event' ? V2_1_NEW_EVENT_POLICY.livenessSeconds : V2_1_LIVENESS_SECONDS);
        const t = v2_1Timing({ closeTime, liveness, kind });
        return { liveness, voidAfter: t.voidAfter, extraParams: { tradingCutoff: t.tradingCutoff } };
      },
    };
  }
  if (ARCSIGNAL_V2_ENABLED && ARCSIGNAL_V2_FACTORY_ADDRESS) {
    return {
      generation: 'v2',
      address: ARCSIGNAL_V2_FACTORY_ADDRESS,
      abi: ARCSIGNAL_FACTORY_V2_ABI,
      createdEvent: 'MarketCreatedV2',
      timing: (closeTime) => ({
        liveness: V2_LIVENESS_SECONDS, voidAfter: closeTime + V2_LIVENESS_SECONDS + V2_VOID_GRACE_SECONDS, extraParams: {},
      }),
    };
  }
  return null;
}
