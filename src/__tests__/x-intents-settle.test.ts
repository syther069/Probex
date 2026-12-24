import { describe, expect, it } from 'vitest';
import {
  closeEligibility, marketPhase, proposalDeadline, proposeEligibility,
  requestEligibility, settleEligibility, settleGate, settleKindGate, voidEligibility, type MarketSnapshot,
} from '@/lib/x-intents-settle';

const KEY = `0x${'ab'.repeat(32)}` as const;
const ZERO = `0x${'0'.repeat(64)}` as const;
const DAY = 86_400n;
const base: MarketSnapshot = {
  nowSec: 1_000_000n, marketState: 0, closeTime: 1_000_000n + DAY, tradingCutoff: 3_600n, closedEarlyAt: 0n, oracleState: 0, outcome: 0,
  voidAfter: 1_000_000n + 10n * DAY, liveness: DAY, proposerBond: 50_000_000n, requestKey: ZERO, requestState: null, requestLiveness: null,
  requestProposedAt: null, requestPrice: null,
};
const closed: MarketSnapshot = { ...base, marketState: 1, closedEarlyAt: 999_000n };
const requested: MarketSnapshot = { ...closed, oracleState: 1, requestKey: KEY, requestState: 1, requestLiveness: DAY };
const ok = { signer: '0xAA', proposer: '0xaa', balance: 100_000_000n };

describe('settleGate', () => {
  const input = { enabled: 'true', networkId: 'testnet' as const, chainId: 5_042_002, rpcChainId: 5_042_002, allowNetworks: undefined };
  it('passes on testnet with the flag on', () => expect(settleGate(input).ok).toBe(true));
  it('refuses when the flag is off or unset', () => {
    expect(settleGate({ ...input, enabled: undefined }).ok).toBe(false);
    expect(settleGate({ ...input, enabled: 'false' }).ok).toBe(false);
  });
  it('refuses mainnet in code and a mismatching RPC chain', () => {
    expect(settleGate({ ...input, networkId: 'mainnet', chainId: 5_042_001 }).ok).toBe(false);
    expect(settleGate({ ...input, rpcChainId: 1 }).ok).toBe(false);
    expect(settleGate({ ...input, rpcChainId: null }).ok).toBe(false);
  });
  it('refuses when testnet is not in the allow list', () => expect(settleGate({ ...input, allowNetworks: 'mainnet' }).ok).toBe(false));
});

describe('settleKindGate', () => {
  it('allows event and word_watch only', () => {
    expect(settleKindGate('event').ok).toBe(true);
    expect(settleKindGate('word_watch').ok).toBe(true);
    expect(settleKindGate('price').ok).toBe(false);
  });
});

describe('marketPhase', () => {
  it('walks open, closed early, closed, requested, proposed, disputed, settled, voided', () => {
    expect(marketPhase(base)).toBe('open');
    expect(marketPhase(closed)).toBe('closed_early');
    expect(marketPhase({ ...closed, closedEarlyAt: 0n })).toBe('closed');
    expect(marketPhase(requested)).toBe('resolution_requested');
    expect(marketPhase({ ...requested, oracleState: 2 })).toBe('proposed');
    expect(marketPhase({ ...requested, oracleState: 3 })).toBe('disputed');
    expect(marketPhase({ ...requested, oracleState: 4, marketState: 2 })).toBe('settled');
    expect(marketPhase({ ...closed, marketState: 3 })).toBe('voided');
  });
});

describe('closeEligibility and requestEligibility', () => {
  it('closes only an open market', () => {
    expect(closeEligibility(base).ok).toBe(true);
    expect(closeEligibility(closed).ok).toBe(false);
    expect(closeEligibility(requested).ok).toBe(false);
  });
  it('requests only a closed market with no request and time left', () => {
    expect(requestEligibility(base).ok).toBe(false);
    expect(requestEligibility(closed).ok).toBe(true);
    expect(requestEligibility(requested).ok).toBe(false);
    expect(requestEligibility({ ...closed, nowSec: base.voidAfter }).ok).toBe(false);
  });
  it('voids only a closed market past voidAfter that has no undisputed proposal', () => {
    const late = { ...closed, nowSec: base.voidAfter };
    expect(voidEligibility(late).ok).toBe(true);
    expect(voidEligibility({ ...late, nowSec: base.voidAfter - 1n }).ok).toBe(false);
    expect(voidEligibility({ ...late, oracleState: 2 }).ok).toBe(false);
    expect(voidEligibility({ ...late, oracleState: 3 }).ok).toBe(true);
    expect(voidEligibility({ ...late, marketState: 0 }).ok).toBe(false);
    expect(voidEligibility({ ...late, marketState: 2 }).ok).toBe(false);
  });
});

describe('settleEligibility', () => {
  const proposed: MarketSnapshot = { ...requested, oracleState: 2, requestState: 2, requestProposedAt: base.nowSec - DAY, requestPrice: 10n ** 18n };
  it('finalizes a proposal once its dispute window is over, to the second, and says when that is', () => {
    expect(settleEligibility(proposed)).toEqual({ ok: true, result: 'YES' });
    expect(settleEligibility({ ...proposed, requestProposedAt: base.nowSec - DAY + 1n })).toEqual({ ok: false, reason: expect.stringMatching(/dispute window ends at 1970-01-12T/) });
  });
  it('still finalizes past the void time: an undisputed proposal can no longer void', () => {
    expect(settleEligibility({ ...proposed, nowSec: base.voidAfter + 1n }).ok).toBe(true);
  });
  it('names the proposed result', () => {
    const result = (requestPrice: bigint) => { const r = settleEligibility({ ...proposed, requestPrice }); return r.ok ? r.result : null; };
    expect([10n ** 18n, 0n, 5n * 10n ** 17n].map(result)).toEqual(['YES', 'NO', 'VOID']);
  });
  it('refuses with no proposal, a disputed one and a finished market', () => {
    expect(settleEligibility(closed)).toMatchObject({ ok: false, reason: expect.stringMatching(/No result was proposed/) });
    expect(settleEligibility(requested).ok).toBe(false);
    expect(settleEligibility({ ...proposed, oracleState: 3, requestState: 3 })).toMatchObject({ ok: false, reason: expect.stringMatching(/arbiter/) });
    expect(settleEligibility({ ...proposed, marketState: 2, oracleState: 4 }).ok).toBe(false);
    expect(settleEligibility({ ...proposed, marketState: 3 }).ok).toBe(false);
  });
});

describe('proposeEligibility', () => {
  it('maps YES, NO and void to the oracle prices', () => {
    const price = (choice: 'YES' | 'NO' | 'VOID') => { const r = proposeEligibility({ snapshot: requested, choice, ...ok }); return r.ok ? r.price : null; };
    expect(price('YES')).toBe(10n ** 18n);
    expect(price('NO')).toBe(0n);
    expect(price('VOID')).toBe(5n * 10n ** 17n);
  });
  it('refuses an open market, with a pointer to close first', () => {
    const r = proposeEligibility({ snapshot: base, choice: 'YES', ...ok });
    expect(r).toMatchObject({ ok: false }); expect((r as { reason: string }).reason).toMatch(/still open until 1970-01-/);
  });
  it('refuses when resolution is not requested, with a pointer to request it', () => {
    const r = proposeEligibility({ snapshot: closed, choice: 'YES', ...ok });
    expect(r.ok).toBe(false); expect((r as { reason: string }).reason).toMatch(/Request resolution/);
  });
  it('refuses an already proposed request', () => {
    expect(proposeEligibility({ snapshot: { ...requested, requestState: 2, oracleState: 2 }, choice: 'YES', ...ok }).ok).toBe(false);
  });
  it('refuses a signer that is not the oracle proposer, or a non-settlement oracle', () => {
    expect(proposeEligibility({ snapshot: requested, choice: 'YES', ...ok, proposer: '0xbb' }).ok).toBe(false);
    expect(proposeEligibility({ snapshot: requested, choice: 'YES', ...ok, proposer: null }).ok).toBe(false);
  });
  it('refuses after voidAfter - liveness - 48 h and allows the last second', () => {
    const deadline = proposalDeadline(requested.voidAfter, DAY);
    expect(deadline).toBe(requested.voidAfter - DAY - 172_800n);
    expect(proposeEligibility({ snapshot: { ...requested, nowSec: deadline }, choice: 'YES', ...ok }).ok).toBe(true);
    expect(proposeEligibility({ snapshot: { ...requested, nowSec: deadline + 1n }, choice: 'YES', ...ok }).ok).toBe(false);
  });
  it('blocks only below the 0.05 USDC gas reserve and reports whether the on-chain bond is covered', () => {
    expect(proposeEligibility({ snapshot: requested, choice: 'YES', ...ok, balance: 49_999n }).ok).toBe(false);
    const thin = proposeEligibility({ snapshot: requested, choice: 'YES', ...ok, balance: 50_000n });
    expect(thin).toMatchObject({ ok: true, bond: 50_000_000n, bondCovered: false });
    const rich = proposeEligibility({ snapshot: requested, choice: 'YES', ...ok, balance: 50_050_000n });
    expect(rich).toMatchObject({ ok: true, bondCovered: true });
    // The bond is read from the snapshot, never fixed at 50.
    expect(proposeEligibility({ snapshot: { ...requested, proposerBond: 7n }, choice: 'NO', ...ok })).toMatchObject({ bond: 7n });
  });
});

