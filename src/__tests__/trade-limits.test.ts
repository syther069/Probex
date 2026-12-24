import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buyProblem, MAX_DAY_USDC, MAX_TRADE_USDC, MIN_TRADE_USDC } from '@/lib/trade-limits';
import { tradeBlocked } from '@/lib/trade-country';
import { acceptTerms, TERMS_DATE, termsAccepted } from '@/lib/terms-acceptance';

const U = 1_000_000n;
const free = { blocked: false, spent: 0n };

describe('launch limits (owner, 2026-12-23)', () => {
  it('are 1 to 100 USDC per trade and 500 per wallet per day', () => {
    expect([MIN_TRADE_USDC, MAX_TRADE_USDC, MAX_DAY_USDC]).toEqual([U, 100n * U, 500n * U]);
  });
  it.each([
    ['1 USDC', U, free, null],
    ['just under 1 USDC', U - 1n, free, /minimum is 1 USDC/],
    ['100 USDC', 100n * U, free, null],
    ['just over 100 USDC', 100n * U + 1n, free, /up to 100 USDC at a time/],
    ['the buy that reaches exactly 500', 100n * U, { blocked: false, spent: 400n * U }, null],
    ['the buy that passes 500 by the smallest amount', 100n * U, { blocked: false, spent: 400n * U + 1n }, /still buy for 99\.99 USDC/],
    ['a wallet with less than 1 USDC left', U, { blocked: false, spent: 499n * U + 1n }, /reached 500 USDC/],
    ['a wallet far above the limit (it used the contract directly)', U, { blocked: false, spent: 900n * U }, /reached 500 USDC/],
    ['a blocked visitor, before anything is typed', 0n, { blocked: true, spent: 0n }, /country/],
  ])('%s', (_name, amount, check, expected) => {
    const problem = buyProblem(amount, check);
    if (expected === null) expect(problem).toBeNull(); else expect(problem).toMatch(expected);
  });
  it('says that selling and claiming still work', () => {
    expect(buyProblem(U, { blocked: true, spent: 0n })).toMatch(/still sell and claim/);
    expect(buyProblem(U, { blocked: false, spent: 500n * U })).toMatch(/still sell and claim/);
  });
  it('checks the amount alone while the wallet has not been checked yet', () => {
    expect(buyProblem(100n * U, null)).toBeNull(); expect(buyProblem(101n * U, null)).toMatch(/100 USDC/);
  });
});

describe('the country setting', () => {
  it('is off while it is empty, whatever the country is', () => {
    for (const setting of [undefined, '', ' ', ',']) for (const country of ['US', null]) expect(tradeBlocked(country, setting)).toBe(false);
  });
  it('blocks the listed countries only', () => {
    expect(tradeBlocked('KP', 'IR, kp')).toBe(true); expect(tradeBlocked('kp', 'KP')).toBe(true);
    expect(tradeBlocked('IN', 'IR,KP')).toBe(false);
  });
  it('blocks a visitor whose country is not known while it is on', () => {
    for (const country of [null, '', 'XX', 'T1']) expect(tradeBlocked(country, 'KP'), String(country)).toBe(true);
  });
  it('fails on a value that is not a list of two-letter codes, instead of blocking nobody', () => {
    for (const setting of ['Iran', 'IRN', 'IR;KP', 'IR KP', '*']) expect(() => tradeBlocked('IN', setting), setting).toThrow(/two-letter/);
  });
});

describe('accepting the terms', () => {
  const wallet = '0xAbCdEf0000000000000000000000000000000001';
  let store: Map<string, string>;
  beforeEach(() => {
    store = new Map();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
  });
  it('is remembered for this wallet, in any letter case, and for no other', () => {
    expect(termsAccepted(wallet)).toBe(false);
    acceptTerms(wallet);
    expect(termsAccepted(wallet.toLowerCase())).toBe(true);
    expect(termsAccepted('0x0000000000000000000000000000000000000002')).toBe(false);
  });
  it('is asked again when the terms change', () => {
    const earlier = '0x0000000000000000000000000000000000000004';
    store.set(`probex:terms:${earlier}`, '2020-01-01');
    expect(termsAccepted(earlier)).toBe(false);
  });
  it('lasts for the visit when the browser keeps nothing', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } });
    const other = '0x0000000000000000000000000000000000000003';
    expect(termsAccepted(other)).toBe(false); acceptTerms(other); expect(termsAccepted(other)).toBe(true);
  });
  it('covers the terms that are published now', () => {
    const terms = readFileSync('TERMS.md', 'utf8');
    const shown = new Date(`${TERMS_DATE}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' });
    expect(terms).toContain(`**Last Updated:** ${shown}`);
    expect(terms).toMatch(/mainnet/i); expect(terms).toMatch(/real USDC/);
  });
});
