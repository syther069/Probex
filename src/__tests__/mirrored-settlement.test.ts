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

describe('planMaintenance: settle before void (review I1)', () => {
  it('a proposed result past its liveness settles instead of voiding, even after voidAfter', () => {
    const r = row({ marketState: 'CLOSED', oracleState: 'PROPOSED', closeTime: NOW - 300_000n, voidAfter: NOW - 1n, resolutionRequestedAt: NOW - 100_000n });
    const plan = planMaintenance([r], NOW, new Set());
    expect(plan.settle).toEqual([r.marketAddress]);
    expect(plan.void).toEqual([]);
  });
  it('V2.1: never requests a result that could no longer be proposed with its arbitration window (review I2)', () => {
    const closed = { marketState: 'CLOSED' as const, closeTime: NOW - 10n, liveness: 7_200n };
    expect(planMaintenance([row({ ...closed, voidAfter: NOW + 7_200n + 172_800n })], NOW, new Set()).request).toHaveLength(1);
    expect(planMaintenance([row({ ...closed, voidAfter: NOW + 7_200n + 172_799n })], NOW, new Set()).request).toHaveLength(0);
    expect(planMaintenance([row({ ...closed, isV2_1: false, voidAfter: NOW + 7_200n })], NOW, new Set()).request).toHaveLength(1);
  });
  it('a disputed market past voidAfter still voids (the arbiter had its window)', () => {
    const r = row({ marketState: 'CLOSED', oracleState: 'DISPUTED', closeTime: NOW - 300_000n, voidAfter: NOW - 1n, resolutionRequestedAt: NOW - 100_000n });
    expect(planMaintenance([r], NOW, new Set()).void).toEqual([r.marketAddress]);
  });
});

describe('decideExternalProposal: the venue result, proposed through the same oracle', () => {
  const now = 1_800_000_000;
  const on = { now, minAgeSeconds: 3_600, autoPropose: true };
  const seen = (status: string, sourceOutcome: 'YES' | 'NO' | 'UNDETERMINED' | null, age = 7_200) => ({ status, sourceOutcome, observedAt: now - age });

  it('YES and NO are proposed once the venue result has held for the minimum age', () => {
    expect(decideExternalProposal(seen('SOURCE_RESOLVED', 'YES'), on)).toMatchObject({ action: 'propose', price: ORACLE_YES_PRICE });
    expect(decideExternalProposal(seen('SOURCE_RESOLVED', 'NO'), on)).toMatchObject({ action: 'propose', price: ORACLE_NO_PRICE });
  });
  it('a venue result seen too recently waits (review C1: a flicker must not settle a market)', () => {
    expect(decideExternalProposal(seen('SOURCE_RESOLVED', 'YES', 60), on)).toMatchObject({ action: 'wait' });
    expect(decideExternalProposal({ status: 'SOURCE_RESOLVED', sourceOutcome: 'YES', observedAt: null }, on)).toMatchObject({ action: 'wait' });
  });
  it('a venue that resolved to void is proposed as UNDETERMINED (refund) after the minimum age', () => {
    expect(decideExternalProposal(seen('SOURCE_RESOLVED', 'UNDETERMINED'), on)).toMatchObject({ action: 'propose', price: 500_000_000_000_000_000n });
  });
  it('an ambiguous venue state goes to the operator, never to an automatic void (review C1)', () => {
    expect(decideExternalProposal(seen('SOURCE_AMBIGUOUS', null), on)).toMatchObject({ action: 'manual-review' });
  });
  it('with auto-proposal off, a final venue result goes to the operator', () => {
    expect(decideExternalProposal(seen('SOURCE_RESOLVED', 'YES'), { ...on, autoPropose: false })).toMatchObject({ action: 'manual-review' });
  });
  it('waits while the venue has not settled; no record is manual review', () => {
    expect(decideExternalProposal(seen('SOURCE_PENDING', null), on)).toMatchObject({ action: 'wait' });
    expect(decideExternalProposal(null, on)).toMatchObject({ action: 'manual-review' });
  });
});

import { isMirroredAnalysis } from '@/lib/v2-settlement-keeper';

describe('isMirroredAnalysis', () => {
  it('recognises new (source) and old (oracle.provider = venue) mirrored rows, not crypto or football', () => {
    expect(isMirroredAnalysis(JSON.stringify({ source: 'kalshi', venuePrice: 0.4 }))).toBe(true);
    expect(isMirroredAnalysis(JSON.stringify({ prediction: 'YES', oracle: { provider: 'polymarket' } }))).toBe(true);
    expect(isMirroredAnalysis(JSON.stringify({ oracle: { provider: 'coingecko', symbol: 'BTC' } }))).toBe(false);
    expect(isMirroredAnalysis('not json')).toBe(false);
    expect(isMirroredAnalysis(JSON.stringify({ source: 'x-intent', xIntent: { id: 'x1', kind: 'event', sourceName: 'SEC EDGAR' } }))).toBe(false);
  });
});
