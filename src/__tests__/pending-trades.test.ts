import { beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetTrade, pendingTrades, rememberTrade, saveTradeNow } from '@/lib/pending-trades';

const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as const;
let store: Map<string, string>;
const reply = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
  store = new Map();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
  vi.useFakeTimers({ now: 1_800_000_000_000 });
});

describe('trades the server has not saved yet', () => {
  it('keeps a hash until it is saved, for its own network only', () => {
    rememberTrade('testnet', hash(1)); rememberTrade('testnet', hash(1)); rememberTrade('mainnet', hash(2));
    expect(pendingTrades('testnet')).toEqual([hash(1)]); expect(pendingTrades('mainnet')).toEqual([hash(2)]);
    forgetTrade(hash(1)); expect(pendingTrades('testnet')).toEqual([]);
  });
  it('gives up after two days, because Arc no longer has the receipt, and keeps the newest 20', () => {
    rememberTrade('testnet', hash(1));
    vi.setSystemTime(1_800_000_000_000 + 2 * 86_400_000 + 1);
    expect(pendingTrades('testnet')).toEqual([]);
    for (let i = 1; i <= 25; i++) rememberTrade('testnet', hash(i));
    expect(pendingTrades('testnet')).toHaveLength(20); expect(pendingTrades('testnet')).toContain(hash(25));
  });
  it('works without storage and with damaged storage', () => {
    store.set('probex:unsaved-trades', '{"not":"a list"}'); expect(pendingTrades('testnet')).toEqual([]);
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } });
    expect(() => rememberTrade('testnet', hash(1))).not.toThrow(); expect(pendingTrades('testnet')).toEqual([]);
  });

  it('forgets a trade that was saved, or that the server says is not a trade', async () => {
    for (const [status, body] of [[200, { saved: true }], [422, { saved: false, retry: false }]] as const) {
      rememberTrade('testnet', hash(1));
      const send = reply(status, body);
      expect(await saveTradeNow('testnet', hash(1), send as never)).toBe(status === 200);
      expect(send).toHaveBeenCalledWith('/api/trades', expect.objectContaining({ method: 'POST', body: JSON.stringify({ hash: hash(1) }) }));
      expect(pendingTrades('testnet')).toEqual([]);
    }
  });
  it('keeps it when the server or the connection failed', async () => {
    rememberTrade('testnet', hash(1));
    expect(await saveTradeNow('testnet', hash(1), reply(503, { saved: false, retry: true }) as never)).toBe(false);
    expect(await saveTradeNow('testnet', hash(1), vi.fn(async () => { throw new Error('offline'); }) as never)).toBe(false);
    expect(await saveTradeNow('testnet', hash(1), vi.fn(async () => new Response('<html>', { status: 500 })) as never)).toBe(false);
    expect(pendingTrades('testnet')).toEqual([hash(1)]);
  });
  it('sends the same trade once at a time', async () => {
    const send = reply(200, { saved: true });
    await Promise.all([saveTradeNow('testnet', hash(3), send as never), saveTradeNow('testnet', hash(3), send as never)]);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
