import { describe, expect, it } from 'vitest';
import { arbiterMode, arbiterSentence, marketLiquidityUsdc, versionBadge } from '@/lib/market-honesty';
import { settlementView } from '@/lib/settlement-view';
import { summarizeResolution } from '@/lib/market-insight';

describe('marketLiquidityUsdc', () => {
  it('reads the USDC collateral, not the summed outcome token reserves', () => {
    // Seeding 5 USDC mints 5 YES + 5 NO; collateral stays 5 USDC.
    expect(marketLiquidityUsdc('5000000', '0')).toBe(5);
  });
  it('adds a second raw pool (V1 style) and tolerates bad input', () => {
    expect(marketLiquidityUsdc('2500000', '1500000')).toBe(4);
    expect(marketLiquidityUsdc(undefined, undefined)).toBe(0);
    expect(marketLiquidityUsdc('nope', '-5')).toBe(0);
    expect(marketLiquidityUsdc(5_000_000n, 0n)).toBe(5);
  });
});

describe('versionBadge', () => {
  it('labels V2.1 by a non-null trading cutoff', () => {
    expect(versionBadge(true, 600)).toBe('V2.1');
    expect(versionBadge(true, 0)).toBe('V2.1');
    expect(versionBadge(true, null)).toBe('V2');
    expect(versionBadge(true, undefined)).toBe('V2');
    expect(versionBadge(false, 600)).toBe('V1 Legacy');
  });
});

describe('arbiter wording', () => {
  it('only says multisig when the flag is exactly true', () => {
    expect(arbiterMode({ singleOperator: false, multisig: false })).toBe('single-arbiter');
    expect(arbiterMode({ singleOperator: false, multisig: true })).toBe('multisig');
    expect(arbiterMode({ singleOperator: true, multisig: true })).toBe('operator');
    expect(arbiterMode({ singleOperator: false, multisig: 'yes' as unknown as boolean })).toBe('single-arbiter');
  });
  it('defaults to plain single-wallet wording', () => {
    expect(arbiterSentence('single-arbiter')).toContain('one wallet operated by the ArcSignal team');
    expect(arbiterSentence('single-arbiter')).not.toContain('multisig');
    expect(arbiterSentence('multisig')).toContain('multisig');
  });
  it('flows into the dispute view and the trust note', () => {
    expect(settlementView({ state: 3, proposedAt: 0n, liveness: 0n, proposedPrice: 1n, settledPrice: 0n }, 10).detail).not.toContain('multisig');
    expect(settlementView({ state: 3, proposedAt: 0n, liveness: 0n, proposedPrice: 1n, settledPrice: 0n }, 10, false, true).detail).toContain('multisig');
    const base = { isV2: true, category: 'crypto', livenessSeconds: 3600, settlementLive: true };
    expect(summarizeResolution(base).trustNote).not.toContain('multisig');
    expect(summarizeResolution({ ...base, arbiterMultisig: true }).trustNote).toContain('multisig');
  });
});
