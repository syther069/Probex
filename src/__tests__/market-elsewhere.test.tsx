import { beforeEach, describe, expect, it, vi } from 'vitest';

const s = vi.hoisted(() => ({
  network: 'mainnet' as 'mainnet' | 'testnet', switchOn: 'true',
  exchange: vi.fn(), v2: vi.fn(), indexed: vi.fn(), chain: vi.fn(),
}));
// The server's React has `cache`; the one of the tests does not.
vi.mock('react', async (original) => ({ ...(await original<object>()), cache: (f: unknown) => f }));
vi.mock('@/lib/request-network', () => ({ getRequestNetwork: async () => s.network }));
vi.mock('@/lib/exchange/server', () => ({ exchangeMarket: s.exchange, exchangeMarkets: vi.fn() }));
vi.mock('@/lib/v2-repository', () => ({ getV2Market: s.v2, getV2_1Markets: vi.fn() }));
vi.mock('@/lib/indexed-markets', () => ({ getIndexedMarketById: s.indexed }));
vi.mock('@/lib/markets', () => ({ getSingleMarketFromChain: s.chain, serializeMarket: vi.fn() }));
vi.mock('@/lib/contracts-v2_1', async (original) => ({ ...(await original<object>()), ARCSIGNAL_V2_1_ENABLED: true }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => { throw new Error(`redirect ${to}`); }, notFound: () => { throw new Error('not found'); },
  usePathname: () => '/', useRouter: () => ({}),
}));

const { default: Page } = await import('@/app/market/[id]/page');
const ID = `0x${'ab'.repeat(32)}`;
const open = (id = ID) => Page({ params: Promise.resolve({ id }) }).then(() => 'shown', (e: Error) => e.message);

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet'); vi.stubEnv('NEXT_PUBLIC_NETWORK_SWITCH', 'true');
  s.network = 'mainnet';
  s.exchange.mockReset().mockResolvedValue(null); s.v2.mockReset().mockResolvedValue(null);
  s.indexed.mockReset().mockResolvedValue(null); s.chain.mockReset().mockResolvedValue(null);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('a link to a market of the other network', () => {
  it('opens on testnet, for the links that were shared before mainnet opened', async () => {
    s.v2.mockResolvedValue({ id: ID });
    expect(await open()).toBe(`redirect /market/${ID}?network=testnet`);
  });

  it('opens on testnet for the first markets too', async () => {
    s.indexed.mockResolvedValue({ marketId: '42' });
    expect(await open('42')).toBe('redirect /market/42?network=testnet');
  });

  it('opens on testnet also when the exchange server does not answer', async () => {
    s.exchange.mockRejectedValue(new Error('down')); s.v2.mockResolvedValue({ id: ID });
    expect(await open()).toBe(`redirect /market/${ID}?network=testnet`);
  });

  it('opens on mainnet for a visitor who has chosen testnet', async () => {
    s.network = 'testnet'; s.exchange.mockResolvedValue({ id: ID });
    expect(await open()).toBe(`redirect /market/${ID}?network=mainnet`);
  });

  it('says not found when neither has it, and that mainnet does not answer when only that is known', async () => {
    expect(await open()).toBe('not found');
    s.network = 'testnet';
    expect(await open()).toBe('not found');
    s.exchange.mockRejectedValue(new Error('down'));
    expect(await open()).toBe('not found');
    s.network = 'mainnet';
    expect(await open()).toBe('shown');
  });

  it('is never looked for elsewhere while the site has one network', async () => {
    vi.stubEnv('NEXT_PUBLIC_NETWORK_SWITCH', 'false'); s.network = 'testnet'; s.exchange.mockResolvedValue({ id: ID });
    expect(await open()).toBe('not found');
    expect(s.exchange).not.toHaveBeenCalled();
  });
});
