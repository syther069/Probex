import type { Address } from 'viem';

/** Must match ArcSignalSettlementOracleV2_1.ARBITRATION_WINDOW. */
const V2_1_ARBITRATION_WINDOW = 172_800n;

/**
 * Which maintenance call each V2 / V2.1 market needs (maintain-v2). Pure, so it is tested without a chain.
 * Rebuild plan Phase 4 adds: close a V2.1 mirrored market early once its venue has settled, and request the result
 * of an early-closed market before its scheduled close.
 */
export type MaintenanceRow = {
  marketId: string;
  marketAddress: Address;
  marketState: 'OPEN' | 'CLOSED' | 'RESOLVED' | 'VOIDED';
  oracleState: 'NONE' | 'REQUESTED' | 'PROPOSED' | 'DISPUTED' | 'SETTLED';
  closeTime: bigint;
  liveness: bigint;
  voidAfter: bigint;
  resolutionRequestedAt: bigint | null;
  isV2_1: boolean;
  closedEarlyAt: bigint | null;
};

export type MaintenancePlan = { close: Address[]; closeEarly: Address[]; request: Address[]; settle: Address[]; void: Address[] };

/** `venueSettled`: market ids (lowercase) whose venue has a final result, stopped trading or sits at an extreme price. */
export function planMaintenance(rows: MaintenanceRow[], now: bigint, venueSettled: Set<string>): MaintenancePlan {
  const plan: MaintenancePlan = { close: [], closeEarly: [], request: [], settle: [], void: [] };
  for (const row of rows) {
    const closed = row.closeTime <= now || row.closedEarlyAt !== null;
    if (row.marketState === 'OPEN' && row.closeTime <= now) plan.close.push(row.marketAddress);
    if (row.isV2_1 && row.marketState === 'OPEN' && row.closeTime > now && venueSettled.has(row.marketId.toLowerCase())) {
      plan.closeEarly.push(row.marketAddress);
    }
    // Settle before void (review I1): a proposed result cannot be voided, and only proposed results can settle
    // (disputes wait for the arbiter); a too-early call no-ops in the batch.
    if (row.oracleState === 'PROPOSED' && row.resolutionRequestedAt !== null && now >= row.resolutionRequestedAt + row.liveness) {
      plan.settle.push(row.marketAddress);
    } else if (row.voidAfter <= now) {
      if (row.oracleState !== 'PROPOSED') plan.void.push(row.marketAddress);
    } else if (row.oracleState === 'NONE' && closed && now + row.liveness + (row.isV2_1 ? V2_1_ARBITRATION_WINDOW : 0n) <= row.voidAfter) {
      // V2.1 proposals must also leave the arbitration window (review I2); requesting later only wastes gas.
      plan.request.push(row.marketAddress);
    }
  }
  return plan;
}
