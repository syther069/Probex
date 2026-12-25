import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isNewWallet, signInToProfile } from '@/lib/profile-sign-in';

const A = '0x1111111111111111111111111111111111111111' as const;
const B = '0x2222222222222222222222222222222222222222' as const;
const store = new Map<string, string>();
const fetchMock = vi.fn();
const sign = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const rejected = Object.assign(new Error('User rejected the request.'), { name: 'UserRejectedRequestError' });

beforeEach(() => {
  store.clear();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k),
  });
  fetchMock.mockReset().mockImplementation(async (_url: string, init?: RequestInit) => (init?.method === 'POST' ? new Response(null, { status: 204 }) : json({ signedIn: false, message: 'M' })));
  sign.mockReset().mockResolvedValue('0xsig');
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('signInToProfile', () => {
  it('asks for one signature and sends it with the address', async () => {
    expect(await signInToProfile(A, sign)).toBe('ok');
    expect(sign).toHaveBeenCalledTimes(1);
    expect(sign).toHaveBeenCalledWith('M');
    expect(JSON.parse(String(fetchMock.mock.calls[1][1].body))).toEqual({ address: A, message: 'M', signature: '0xsig' });
  });

  it('never opens the wallet when the session is still valid', async () => {
    fetchMock.mockResolvedValue(json({ signedIn: true }));
    expect(await signInToProfile(A, sign)).toBe('ok');
    expect(sign).not.toHaveBeenCalled();
  });

  it('never opens the wallet when sign-in is not set up on the server', async () => {
    fetchMock.mockResolvedValue(json({ error: 'off' }, 503));
    expect(await signInToProfile(A, sign)).toBe('off');
    expect(sign).not.toHaveBeenCalled();
  });

  it('remembers a decline, so it does not ask that wallet by itself again', async () => {
    sign.mockRejectedValue(rejected);
    expect(await signInToProfile(A, sign, { auto: true })).toBe('cancelled');
    expect(await signInToProfile(A, sign, { auto: true })).toBe('cancelled');
    expect(sign).toHaveBeenCalledTimes(1);
    // Another wallet is asked, and the button still works for this one.
    sign.mockResolvedValue('0xsig');
    expect(await signInToProfile(B, sign, { auto: true })).toBe('ok');
    expect(await signInToProfile(A, sign)).toBe('ok');
  });

  it('opens one wallet prompt when two places ask at the same time', async () => {
    const both = await Promise.all([signInToProfile(A, sign, { auto: true }), signInToProfile(A, sign)]);
    expect(both).toEqual(['ok', 'ok']);
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it('says it failed when the server or the network does not accept it, and can be tried again', async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => (init?.method === 'POST' ? json({}, 401) : json({ signedIn: false, message: 'M' })));
    expect(await signInToProfile(A, sign)).toBe('failed');
    fetchMock.mockRejectedValue(new Error('offline'));
    expect(await signInToProfile(A, sign)).toBe('failed');
  });

  it('works when the browser blocks storage', async () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem: () => { throw new Error('blocked'); } });
    expect(await signInToProfile(A, sign, { auto: true })).toBe('ok');
  });
});

describe('isNewWallet', () => {
  it('is true for a wallet the user just connected or switched to', () => {
    expect(isNewWallet({ status: 'connecting', address: undefined }, { status: 'connected', address: A })).toBe(true);
    expect(isNewWallet({ status: 'disconnected', address: undefined }, { status: 'connected', address: A })).toBe(true);
    expect(isNewWallet({ status: 'connected', address: A }, { status: 'connected', address: B })).toBe(true);
  });

  it('is false on a page load that restores the wallet, and when nothing changed', () => {
    expect(isNewWallet(null, { status: 'connected', address: A })).toBe(false);
    expect(isNewWallet({ status: 'reconnecting', address: A }, { status: 'connected', address: A })).toBe(false);
    expect(isNewWallet({ status: 'connected', address: A }, { status: 'connected', address: A.toUpperCase().replace('0X', '0x') as typeof A })).toBe(false);
    expect(isNewWallet({ status: 'connected', address: A }, { status: 'disconnected', address: undefined })).toBe(false);
  });
});
