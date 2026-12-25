import { beforeEach, describe, expect, it, vi } from 'vitest';

const HASH = `0x${'ab'.repeat(32)}`;
const s = vi.hoisted(() => ({
  target: { chain: { id: 5042002 }, sql: () => 'sql' } as unknown, live: true,
  readTrade: vi.fn(), saveTrade: vi.fn(), isTradeSaved: vi.fn(),
}));
vi.mock('@/lib/market-index-targets', () => ({ indexTarget: () => s.target }));
vi.mock('@/lib/market-scope', () => ({ marketScope: (network: string) => ({ network, live: s.live }) }));
vi.mock('@/lib/router-trades', () => ({ networkClient: () => 'client' }));
vi.mock('@/lib/trade-records', () => ({ readTrade: s.readTrade, saveTrade: s.saveTrade, isTradeSaved: s.isTradeSaved }));

const { POST } = await import('@/app/api/trades/route');
let visitor = 0;
const send = (body: unknown, ip = `10.0.0.${visitor}`) => POST(new Request('https://probex.test/api/trades', {
  method: 'POST', headers: { 'x-real-ip': ip, 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body),
}));

beforeEach(() => {
  visitor += 1;
  vi.unstubAllEnvs();
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
  s.target = { chain: { id: 5042002 }, sql: () => 'sql' }; s.live = true;
  s.readTrade.mockReset().mockResolvedValue({ status: 'ok', record: { hash: HASH } });
  s.saveTrade.mockReset().mockResolvedValue(undefined);
  s.isTradeSaved.mockReset().mockResolvedValue(false);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('POST /api/trades', () => {
  it('saves what the chain says about the hash, and nothing the browser adds', async () => {
    const response = await send({ hash: HASH, usdcIn: '999', market: '0xdead', wallet: '0xbeef' });
    expect(response.status).toBe(200); expect(await response.json()).toEqual({ saved: true });
    expect(s.readTrade).toHaveBeenCalledWith('client', s.target, HASH);
    expect(s.saveTrade).toHaveBeenCalledWith('sql', 5042002n, { hash: HASH });
  });
  it('asks the chain nothing about a trade that is stored already', async () => {
    s.isTradeSaved.mockResolvedValue(true);
    expect(await (await send({ hash: HASH })).json()).toEqual({ saved: true });
    expect(s.readTrade).not.toHaveBeenCalled(); expect(s.saveTrade).not.toHaveBeenCalled();
  });
  it('refuses anything but one transaction hash', async () => {
    for (const bad of [{}, { hash: '0x12' }, { hash: `${HASH}'; drop table` }, { hash: [HASH] }, 'not json', `{"hash":"${HASH}","x":"${'y'.repeat(5000)}"}`]) {
      expect((await send(bad)).status).toBe(400);
    }
    expect(s.isTradeSaved).not.toHaveBeenCalled(); expect(s.readTrade).not.toHaveBeenCalled();
  });
  it('tells the browser to try again when the receipt is not there yet or saving failed', async () => {
    s.readTrade.mockResolvedValue({ status: 'pending' });
    let response = await send({ hash: HASH }); expect(response.status).toBe(202); expect(await response.json()).toMatchObject({ saved: false, retry: true });
    s.readTrade.mockResolvedValue({ status: 'ok', record: { hash: HASH } }); s.saveTrade.mockRejectedValue(new Error('postgres://user:secret@host'));
    response = await send({ hash: HASH }); expect(response.status).toBe(503);
    const text = await response.text(); expect(JSON.parse(text)).toMatchObject({ saved: false, retry: true }); expect(text).not.toContain('secret');
  });
  it('tells the browser to forget a transaction that is not a Probex trade', async () => {
    s.readTrade.mockResolvedValue({ status: 'refused', reason: 'This transaction is not a Probex trade.' });
    const response = await send({ hash: HASH }); expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ saved: false, retry: false, error: 'This transaction is not a Probex trade.' });
    expect(s.saveTrade).not.toHaveBeenCalled();
  });
  it('limits one visitor without stopping another', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) statuses.push((await send({ hash: HASH }, '10.9.9.9')).status);
    expect(statuses.slice(0, 30).every((status) => status === 200)).toBe(true); expect(statuses[30]).toBe(429);
    expect((await send({ hash: HASH }, '10.9.9.8')).status).toBe(200);
  });
  it('writes nothing while recording is switched off, before contracts are set, or in prelaunch', async () => {
    vi.stubEnv('TRADE_RECORDING', 'off'); expect((await send({ hash: HASH })).status).toBe(503);
    vi.unstubAllEnvs(); s.target = null; expect((await send({ hash: HASH })).status).toBe(404);
    s.target = {}; s.live = false; expect((await send({ hash: HASH })).status).toBe(404);
    expect(s.saveTrade).not.toHaveBeenCalled(); expect(s.isTradeSaved).not.toHaveBeenCalled();
  });
});
