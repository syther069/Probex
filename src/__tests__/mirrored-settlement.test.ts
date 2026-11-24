import { describe, expect, it } from 'vitest';
import { planMaintenance, type MaintenanceRow } from '@/lib/v2-maintenance-plan';
import { decideExternalProposal } from '@/lib/v2-settlement-keeper';
import { ORACLE_NO_PRICE, ORACLE_YES_PRICE } from '@/lib/settlement-oracle-abi';

const NOW = 1_800_000_000n;
const row = (over: Partial<MaintenanceRow>): MaintenanceRow => ({
  marketId: `0x${'1'.repeat(64)}`, marketAddress: `0x${'a'.repeat(40)}`, marketState: 'OPEN', oracleState: 'NONE',
  closeTime: NOW + 86_400n, liveness: 7_200n, voidAfter: NOW + 86_400n + 200_000n, resolutionRequestedAt: null,
  isV2_1: true, closedEarlyAt: null, ...over,
});

describe('planMaintenance', () => {
  it('closes early a V2.1 market whose venue settled, never a V2 market', () => {
    const settled = new Set([`0x${'1'.repeat(64)}`]);
    expect(planMaintenance([row({})], NOW, settled).closeEarly).toEqual([`0x${'a'.repeat(40)}`]);
    expect(planMaintenance([row({ isV2_1: false })], NOW, settled).closeEarly).toEqual([]);
    expect(planMaintenance([row({})], NOW, new Set()).closeEarly).toEqual([]);
  });

  it('requests the result of an early-closed market before its scheduled close', () => {
    const plan = planMaintenance([row({ marketState: 'CLOSED', closedEarlyAt: NOW - 60n })], NOW, new Set());
    expect(plan.request).toEqual([`0x${'a'.repeat(40)}`]);
  });

  it('keeps the existing rules: sync after close, void after voidAfter, settle after liveness', () => {
    const closed = row({ closeTime: NOW - 10n });
    expect(planMaintenance([closed], NOW, new Set()).close).toEqual([closed.marketAddress]);
    expect(planMaintenance([row({ voidAfter: NOW - 1n, closeTime: NOW - 300_000n })], NOW, new Set()).void).toHaveLength(1);
    const proposed = row({ marketState: 'CLOSED', oracleState: 'PROPOSED', closeTime: NOW - 9_000n, resolutionRequestedAt: NOW - 8_000n });
    expect(planMaintenance([proposed], NOW, new Set()).settle).toHaveLength(1);
  });
});

describe('decideExternalProposal: the venue result, proposed through the same oracle', () => {
  it('YES and NO are proposed as such', () => {
    expect(decideExternalProposal({ status: 'SOURCE_RESOLVED', sourceOutcome: 'YES' })).toMatchObject({ action: 'propose', price: ORACLE_YES_PRICE });
    expect(decideExternalProposal({ status: 'SOURCE_RESOLVED', sourceOutcome: 'NO' })).toMatchObject({ action: 'propose', price: ORACLE_NO_PRICE });
  });
  it('an undetermined or ambiguous venue result is proposed as UNDETERMINED (void, refund)', () => {
    expect(decideExternalProposal({ status: 'SOURCE_RESOLVED', sourceOutcome: 'UNDETERMINED' })).toMatchObject({ action: 'propose', price: 500_000_000_000_000_000n });
    expect(decideExternalProposal({ status: 'SOURCE_AMBIGUOUS', sourceOutcome: null })).toMatchObject({ action: 'propose', price: 500_000_000_000_000_000n });
  });
  it('waits while the venue has not settled; no record is manual review', () => {
    expect(decideExternalProposal({ status: 'SOURCE_PENDING', sourceOutcome: null })).toMatchObject({ action: 'wait' });
    expect(decideExternalProposal(null)).toMatchObject({ action: 'manual-review' });
  });
});

import { isMirroredAnalysis } from '@/lib/v2-settlement-keeper';

describe('isMirroredAnalysis', () => {
  it('recognises new (source) and old (oracle.provider = venue) mirrored rows, not crypto or football', () => {
    expect(isMirroredAnalysis(JSON.stringify({ source: 'kalshi', venuePrice: 0.4 }))).toBe(true);
    expect(isMirroredAnalysis(JSON.stringify({ prediction: 'YES', oracle: { provider: 'polymarket' } }))).toBe(true);
    expect(isMirroredAnalysis(JSON.stringify({ oracle: { provider: 'coingecko', symbol: 'BTC' } }))).toBe(false);
    expect(isMirroredAnalysis('not json')).toBe(false);
  });
});
