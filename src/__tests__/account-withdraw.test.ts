import { describe, expect, it } from 'vitest';
import { maxWithdrawAmount, validateWithdraw } from '@/lib/account/withdraw';

const OTHER = '0x1111111111111111111111111111111111111111' as const;
const SELF = '0x2222222222222222222222222222222222222222' as const;
const base = { to: OTHER, amount: '1', balance: 5_000_000n, self: SELF };

describe('validateWithdraw', () => {
  it('accepts a valid withdrawal', () => {
    expect(validateWithdraw(base)).toEqual({ ok: true, amount: 1_000_000n });
  });
  it('rejects an invalid address', () => {
    expect(validateWithdraw({ ...base, to: '0x123' })).toEqual({ ok: false, reason: 'Enter a valid Arc address' });
  });
  it('rejects the account itself, case-insensitively', () => {
    expect(validateWithdraw({ ...base, to: SELF.toUpperCase().replace('0X', '0x') })).toEqual({ ok: false, reason: 'That is this account' });
  });
  it('rejects zero, empty and malformed amounts', () => {
    for (const amount of ['0', '', '0.000000', 'abc', '-1', '1.1234567']) {
      expect(validateWithdraw({ ...base, amount })).toEqual({ ok: false, reason: 'Enter an amount' });
    }
  });
  it('keeps the gas reserve', () => {
    expect(validateWithdraw({ ...base, amount: '4.96' })).toEqual({ ok: false, reason: 'Leave 0.05 USDC for network fees' });
    expect(validateWithdraw({ ...base, amount: '4.95' })).toEqual({ ok: true, amount: 4_950_000n });
  });
});

describe('maxWithdrawAmount', () => {
  it('is the balance minus the reserve', () => {
    expect(maxWithdrawAmount(1_000_000n)).toBe('0.95');
    expect(maxWithdrawAmount(10_000n)).toBe('0');
  });
});
