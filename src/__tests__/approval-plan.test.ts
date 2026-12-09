import { describe, expect, it } from 'vitest';
import { APPROVAL_BUDGET_MULTIPLE, approvalAmount, planApproval, sellConfirmations } from '@/lib/approval-plan';

describe('approvalAmount', () => {
  it('asks for a budget of several trades by default', () => {
    expect(APPROVAL_BUDGET_MULTIPLE).toBe(5n);
    expect(approvalAmount(2_000_000n, false)).toBe(10_000_000n);
  });
  it('asks for the exact amount when requested', () => {
    expect(approvalAmount(2_000_000n, true)).toBe(2_000_000n);
  });
});

describe('planApproval', () => {
  it('skips the approval when the allowance already covers the amount', () => {
    expect(planApproval({ allowance: 5_000_000n, needed: 5_000_000n, exact: false })).toEqual({ needsApproval: false, approveAmount: 0n });
    expect(planApproval({ allowance: 9_000_000n, needed: 5_000_000n, exact: true })).toEqual({ needsApproval: false, approveAmount: 0n });
  });
  it('approves a budget when the allowance is too low', () => {
    expect(planApproval({ allowance: 4_999_999n, needed: 5_000_000n, exact: false })).toEqual({ needsApproval: true, approveAmount: 25_000_000n });
  });
  it('approves the exact amount when the allowance is too low and exact is chosen', () => {
    expect(planApproval({ allowance: 0n, needed: 5_000_000n, exact: true })).toEqual({ needsApproval: true, approveAmount: 5_000_000n });
  });
  it('never approves for a zero amount', () => {
    expect(planApproval({ allowance: 0n, needed: 0n, exact: false })).toEqual({ needsApproval: false, approveAmount: 0n });
  });
});

describe('sellConfirmations', () => {
  it('counts one wallet confirmation for a V2.1 sell with allowance', () => {
    expect(sellConfirmations({ v21: true, needsApproval: false })).toBe(1);
  });
  it('counts two for a V2.1 sell that needs an approval', () => {
    expect(sellConfirmations({ v21: true, needsApproval: true })).toBe(2);
  });
  it('counts swap and merge for older markets, plus approval when needed', () => {
    expect(sellConfirmations({ v21: false, needsApproval: false })).toBe(2);
    expect(sellConfirmations({ v21: false, needsApproval: true })).toBe(3);
  });
});
