import { describe, expect, it } from 'vitest';
import { describeSendResult, tradeButtonState } from '@/lib/account/quote';

const base = { status: 'signed-in' as const, balance: 5_000_000n, amount: 1_000_000n, tradingOpen: true, side: 'YES' as const };

describe('tradeButtonState', () => {
  it('asks signed-out users to sign in', () => {
    expect(tradeButtonState({ ...base, status: 'signed-out' })).toEqual({ enabled: true, label: 'Sign in to trade' });
  });
  it('asks read-only users to reconnect', () => {
    expect(tradeButtonState({ ...base, status: 'read-only' })).toEqual({ enabled: true, label: 'Reconnect wallet' });
  });
  it('waits while the account restores', () => {
    expect(tradeButtonState({ ...base, status: 'restoring' }).enabled).toBe(false);
  });
  it('shows closed trading', () => {
    expect(tradeButtonState({ ...base, tradingOpen: false })).toEqual({ enabled: false, label: 'Trading closed' });
  });
  it('asks for an amount', () => {
    expect(tradeButtonState({ ...base, amount: 0n })).toEqual({ enabled: false, label: 'Enter an amount' });
  });
  it('enforces the 1 USDC minimum', () => {
    expect(tradeButtonState({ ...base, amount: 999_999n })).toEqual({ enabled: false, label: 'Minimum is 1 USDC' });
  });
  it('never spends into the gas reserve', () => {
    expect(tradeButtonState({ ...base, balance: 1_049_999n })).toEqual({ enabled: false, label: 'Add USDC to cover the network fee' });
    expect(tradeButtonState({ ...base, balance: 1_050_000n })).toEqual({ enabled: true, label: 'Buy YES' });
  });
  it('says not enough USDC when the balance is below the amount', () => {
    expect(tradeButtonState({ ...base, balance: 900_000n })).toEqual({ enabled: false, label: 'Not enough USDC' });
  });
  it('labels the NO side', () => {
    expect(tradeButtonState({ ...base, side: 'NO' })).toEqual({ enabled: true, label: 'Buy NO' });
  });
  it('waits for the first balance read', () => {
    expect(tradeButtonState({ ...base, balance: null }).enabled).toBe(false);
  });
});

describe('describeSendResult', () => {
  const hash = '0xabc' as const;
  it('reports success with the fee', () => {
    const r = describeSendResult({ userOpHash: hash, txHash: '0xdef', status: 'success', feeUsdc: 12_345n });
    expect(r.kind).toBe('success');
    expect(r.text).toContain('0.012345 USDC');
  });
  it('reports pending with the hash', () => {
    const r = describeSendResult({ userOpHash: hash, txHash: null, status: 'pending', feeUsdc: null });
    expect(r.kind).toBe('pending');
    expect(r.text).toContain('Pending');
  });
  it('reports a revert plainly', () => {
    expect(describeSendResult({ userOpHash: hash, txHash: '0xdef', status: 'reverted', feeUsdc: null }).kind).toBe('reverted');
  });
  it('reports cancel without an error', () => {
    expect(describeSendResult('cancelled')).toEqual({ kind: 'cancelled', text: 'Cancelled' });
  });
});
