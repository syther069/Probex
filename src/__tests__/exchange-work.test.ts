import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { analyticsJson, holdingJson, marketJson, MARKET, portfolioJson } from './fixtures/exchange';

/**
 * Vercel pauses the exchange server when no request is open, so this site asks it to finish its work once the visitor has the
 * answer. `after` is collected here and run by hand, the way Next does it after the response.
 */
const h = vi.hoisted(() => ({ later: [] as (() => unknown)[], noRequest: false }));
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (act: () => unknown) => { if (h.noRequest) throw new Error('`after` was called outside a request scope'); h.later.push(act); } }));
vi.mock('@/lib/rate-limit', async (original) => ({ ...(await original<typeof import('@/lib/rate-limit')>()), rateLimiter: () => () => true }));

const server = vi.fn(); let log: ReturnType<typeof vi.spyOn>;
const answers: Record<string, () => Response | Promise<Response>> = {};
const works = () => server.mock.calls.filter(([url]) => String(url).endsWith('/v1/work'));
/** What Next does once the answer is out. */
const finish = () => Promise.all(h.later.splice(0).map((act) => act()));
const final = (over: object = {}) => ({ ...marketJson(), status: 'final', outcome: 'yes', trading: false, locked: '5000000', ...over });
const ID2 = `0x${'cd'.repeat(32)}`;
let route: typeof import('@/app/api/exchange/[...path]/route'); let work: typeof import('@/lib/exchange/server');
const get = (path: string) => route.GET(new Request(`https://x.test/api/exchange/${path}`), { params: Promise.resolve({ path: path.split('/') }) });
const post = (path: string, body = '{}') => route.POST(new Request(`https://x.test/api/exchange/${path}`, { method: 'POST', body }), { params: Promise.resolve({ path: path.split('/') }) });

beforeEach(async () => {
  vi.resetModules(); vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 }); h.later = []; h.noRequest = false; for (const k of Object.keys(answers)) delete answers[k];
  for (const [k, v] of Object.entries({ NODE_ENV: 'development', NEXT_PUBLIC_EXCHANGE_LOCAL: 'true', EXCHANGE_LOCAL_URL: 'http://127.0.0.1:8797', NEXT_PUBLIC_ARC_NETWORK: 'testnet' })) vi.stubEnv(k, v);
  server.mockReset().mockImplementation(async (url: string) => (answers[String(url).replace('http://127.0.0.1:8797/v1/', '')] ?? (() => Response.json({ state: 'done' })))());
  vi.stubGlobal('fetch', server); log = vi.spyOn(console, 'error').mockImplementation(() => {});
  route = await import('@/app/api/exchange/[...path]/route'); work = await import('@/lib/exchange/server');
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers(); log.mockRestore(); });

describe('after an order or a cancel', () => {
  it('the visitor has the answer first, and then the server is asked to finish', async () => {
    answers.orders = () => Response.json({ hash: '0x1' }, { status: 201 });
    expect((await post('orders', '{"order":{"buy":true}}')).status).toBe(201);
    expect(works()).toHaveLength(0); await finish(); expect(works()).toHaveLength(1);
    expect(works()[0][1]).toMatchObject({ method: 'POST', redirect: 'error' });
    answers[`orders/${MARKET}/cancel`] = () => Response.json({ result: 'cancelled' });
    await post(`orders/${MARKET}/cancel`); await finish(); expect(works()).toHaveLength(2);
  });
  it('a refused order starts nothing', async () => {
    answers.orders = () => Response.json({ error: 'not_enough_usdc' }, { status: 422 });
    await post('orders'); expect(h.later).toHaveLength(0);
  });
  it('a failed call changes nothing for the visitor, and names no address', async () => {
    answers.orders = () => Response.json({ hash: '0x1' }, { status: 201 }); answers.work = () => { throw new TypeError('no way to http://127.0.0.1:8797'); };
    expect((await post('orders')).status).toBe(201); await expect(finish()).resolves.toBeDefined();
    answers.work = () => Response.json({ error: 'not_found' }, { status: 404 }); await post('orders'); await expect(finish()).resolves.toBeDefined();
    expect(JSON.stringify(log.mock.calls)).not.toContain('127.0.0.1');
    h.noRequest = true; expect((await post('orders')).status).toBe(201);
  });
});

describe('when many ask at once', () => {
  it('one call is open and one more waits, and every order has a call that began after it', async () => {
    let open = 0; let most = 0; const ends: (() => void)[] = [];
    answers.work = () => new Promise<Response>((done) => { open += 1; most = Math.max(most, open); ends.push(() => { open -= 1; done(Response.json({ state: 'done' })); }); });
    for (let i = 0; i < 30; i++) work.finishWork();
    const all = finish(); await vi.waitFor(() => expect(ends).toHaveLength(1)); ends[0](); await vi.waitFor(() => expect(ends).toHaveLength(2)); ends[1](); await all;
    expect(works()).toHaveLength(2); expect(most).toBe(1);
    work.finishWork(); const next = finish(); await vi.waitFor(() => expect(ends).toHaveLength(3)); ends[2](); await next;
  });
  it('a market that waits for its payout starts one call a minute, however many look at it', async () => {
    answers[`markets/${MARKET}`] = () => Response.json(final());
    for (let i = 0; i < 20; i++) expect((await get(`markets/${MARKET}`)).status).toBe(200);
    await finish(); expect(works()).toHaveLength(1);
    vi.setSystemTime(Date.now() + 59_000); await get(`markets/${MARKET}`); await finish(); expect(works()).toHaveLength(1);
    vi.setSystemTime(Date.now() + 2_000); await get(`markets/${MARKET}`); await finish(); expect(works()).toHaveLength(2);
    // Another market that became final a moment ago does not wait for that minute.
    work.finishPayouts([{ id: ID2, status: 'final', locked: '1' }]); await finish(); expect(works()).toHaveLength(3);
  });
});

describe('when a page sees a payout that is not done', () => {
  it('it is asked for on the market, the portfolio and Analytics, and not when all are paid', async () => {
    answers[`markets/${MARKET}`] = () => Response.json(final({ locked: '0' })); await get(`markets/${MARKET}`);
    answers[`markets/${MARKET}`] = () => Response.json({ ...marketJson(), status: 'open', locked: '5' }); await get(`markets/${MARKET}`);
    expect(h.later).toHaveLength(0);
    const wallet = `0x${'1'.repeat(40)}`; answers[`wallets/${wallet}/portfolio`] = () => Response.json(portfolioJson({ markets: [holdingJson({}, { status: 'final', outcome: 'yes' })] }));
    await get(`wallets/${wallet}/portfolio`); await finish(); expect(works()).toHaveLength(1);
    vi.setSystemTime(Date.now() + 61_000); answers.analytics = () => Response.json(analyticsJson({ markets: [final()] }));
    await (await import('@/lib/exchange/server')).exchangeNumbers(); await finish(); expect(works()).toHaveLength(2);
  });
  it('and whenever the console opens', async () => {
    answers.markets = () => Response.json({ markets: [marketJson()] }); answers.health = () => Response.json({}, { status: 503 });
    await (await import('@/lib/exchange/server')).exchangeForConsole(); await finish(); expect(works()).toHaveLength(1);
  });
});

it('no browser can start it, and a closed mainnet starts nothing', async () => {
  expect((await post('work')).status).toBe(404); expect((await get('work')).status).toBe(404); expect(server).not.toHaveBeenCalled();
  vi.stubEnv('NODE_ENV', 'production'); work.finishWork(); expect(h.later).toHaveLength(0);
});
it('the routes may run long enough for the answer and two calls after it', async () => {
  expect(route.maxDuration).toBeGreaterThanOrEqual(12 + 2 * work.WORK_SECONDS);
  expect((await import('@/app/probex-console-internal/exchange/[step]/route')).maxDuration).toBe(route.maxDuration);
});
