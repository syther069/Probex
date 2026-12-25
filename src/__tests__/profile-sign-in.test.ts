import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConfig, createStorage, http } from 'wagmi';
import { connect, disconnect, reconnect } from 'wagmi/actions';
import { mainnet } from 'wagmi/chains';
import { mock } from 'wagmi/connectors';
import { onNewWallet, signInToProfile } from '@/lib/profile-sign-in';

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

describe('onNewWallet', () => {
  const setup = () => {
    const memory = new Map<string, string>();
    const config = createConfig({
      chains: [mainnet], transports: { [mainnet.id]: http('http://localhost:1') }, connectors: [mock({ accounts: [A, B], features: { reconnect: true } })], multiInjectedProviderDiscovery: false,
      storage: createStorage({ storage: { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => void memory.set(k, v), removeItem: (k) => void memory.delete(k) } }),
    });
    const seen: string[] = [];
    const stop = onNewWallet(config, (address) => { seen.push(address.toLowerCase()); });
    return { config, seen, stop };
  };

  it('tells of a wallet the user connects, and of one they switch to', async () => {
    const { config, seen, stop } = setup();
    await connect(config, { connector: config.connectors[0] });
    expect(seen).toEqual([A]);
    config.connectors[0].emitter.emit('change', { accounts: [B] });
    expect(seen).toEqual([A, B]);
    config.connectors[0].emitter.emit('change', { accounts: [B] });
    config.connectors[0].emitter.emit('change', { chainId: 1 });
    await disconnect(config);
    expect(seen).toEqual([A, B]);
    stop();
  });

  it('is silent when a page load only restores the wallet, however fast that is', async () => {
    const { config, seen, stop } = setup();
    await connect(config, { connector: config.connectors[0] });
    seen.length = 0;
    await reconnect(config);
    expect(config.state.status).toBe('connected');
    // As this site starts: with server rendering on, wagmi has forgotten which wallet was current and finds it again.
    config.setState((x) => ({ ...x, connections: new Map(), current: null, status: 'disconnected' }));
    await reconnect(config);
    expect(config.state.status).toBe('connected');
    expect(seen).toEqual([]);
    stop();
  });
});
