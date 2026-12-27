import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The Listings part of the console's Creation page, on a mainnet deployment. */
const h = vi.hoisted(() => ({ listings: vi.fn(), table: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {} }) }));
vi.mock('@/lib/admin/guard', () => ({ requireAdminSession: async () => ({ config: { slug: 'console' } }) }));
vi.mock('@/lib/admin/action-store', () => ({ actionTablesReady: async () => true, sqlActionStore: () => ({ recent: async () => [] }) }));
vi.mock('@/lib/admin/views', async (original) => ({ ...(await original<object>()), tableExists: h.table }));
vi.mock('@/lib/x-intents-store', async (original) => ({ ...(await original<object>()), listIntents: async () => [] }));
vi.mock('@/lib/listing-store', async (original) => ({ ...(await original<object>()), consoleListings: h.listings }));

import CreationPage from '@/app/probex-console-internal/creation/page';
import ListingReview, { fillFrom } from '@/app/probex-console-internal/creation/ListingReview';
import { streamedHtml } from './helpers/server-tree';

const NOW = Date.parse('2026-12-28T00:00:00Z') / 1000;
const row = (over: object = {}) => ({
  id: '33333333-3333-4333-8333-333333333333', marketId: `0x${'ab'.repeat(32)}`, status: 'listed' as const, question: 'Will OPM report that federal offices are closed?',
  closeTime: NOW + 8 * 86_400, fingerprint: `0x${'cd'.repeat(32)}`, requests: 7, ...over,
});
const review = (rows: ReturnType<typeof row>[]) => renderToStaticMarkup(<ListingReview base="/console" now={NOW} listings={rows as never} />).replace(/<!-- -->/g, '');
const page = async (net = 'mainnet') => streamedHtml(await CreationPage({ searchParams: Promise.resolve({ net }) }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW * 1000 });
  for (const [k, v] of Object.entries({ NEXT_PUBLIC_ARC_NETWORK: 'mainnet', DATABASE_URL: 'postgres://mainnet.example/db', DATABASE_URL_MAINNET: 'postgres://mainnet.example/db', ENABLE_MAINNET_LISTINGS: 'true' })) vi.stubEnv(k, v);
  h.listings.mockReset().mockResolvedValue([row()]);
  h.table.mockReset().mockResolvedValue(true);
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

describe('listings in the console', () => {
  it('shows who asked, the fingerprint, a seed to pick, and both actions', () => {
    const html = review([row()]);
    for (const part of ['7 wallets asked', `0x${'cd'.repeat(32)}`, 'Seed in USDC', 'Open on Arc', 'Withdraw', `/market/0x${'ab'.repeat(32)}`]) expect(html).toContain(part);
    expect(html).toContain('one person can use many wallets');
    expect(review([row({ requests: 1 })])).toContain('1 wallet asked');
  });

  it('offers no opening when it is too late, opened or withdrawn', () => {
    expect(review([row({ closeTime: NOW + 86_000 })])).not.toContain('Open on Arc</button>');
    expect(review([row({ closeTime: NOW + 86_000 })])).toContain('Too late to open');
    for (const status of ['opened', 'withdrawn']) expect(review([row({ status })])).not.toMatch(/(Open on Arc|Withdraw)<\/button>/);
  });

  it('is on the Creation page of mainnet, and reads nothing on testnet or while it is off', async () => {
    expect(await page()).toContain('7 wallets asked');
    h.listings.mockClear();
    vi.stubEnv('ENABLE_MAINNET_LISTINGS', '');
    expect(await page()).toContain('ENABLE_MAINNET_LISTINGS');
    vi.stubEnv('ENABLE_MAINNET_LISTINGS', 'true');
    vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
    vi.stubEnv('DATABASE_URL_TESTNET', '');
    expect(await page('testnet')).not.toContain('Listings');
    expect(h.listings).not.toHaveBeenCalled();
  });

  it('says which migration is missing, and says calmly when the read fails', async () => {
    h.table.mockResolvedValue(false);
    expect(await page()).toContain('apply migration 020');
    h.table.mockResolvedValue(true);
    h.listings.mockRejectedValue(new Error('secret'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const html = await page();
    log.mockRestore();
    expect(html).toContain('The listings could not be read');
    expect(html).not.toContain('secret');
  });
});

describe('pasting a listing', () => {
  it('fills the form, with the time in UTC, and keeps only known fields', () => {
    const pasted = { kind: 'event', category: 'ECONOMICS', question: 'Q?', rule: 'YES if x. NO otherwise.', ifUnclear: 'NO', sourceName: 'BLS', sourceUrl: 'https://www.bls.gov/', closeTime: '2027-01-05T10:00:00-05:00', sourceChecked: true, id: 'x' };
    expect(fillFrom(JSON.stringify(pasted))).toEqual({ ok: true, form: expect.objectContaining({ kind: 'event', question: 'Q?', closeAt: '2027-01-05T15:00' }) });
    // The owner has to tick this by hand, whatever a file says.
    expect(fillFrom(JSON.stringify(pasted))).toMatchObject({ form: { sourceChecked: false } });
    expect(fillFrom(JSON.stringify({ kind: 'price', symbol: 'btc', threshold: 150000, closeTime: '2027-01-05T15:00:00Z' }))).toMatchObject({ ok: true, form: { kind: 'price', symbol: 'BTC', threshold: '150000' } });
  });
  it('says what is wrong with a file it cannot use', () => {
    expect(fillFrom('{')).toMatchObject({ ok: false, error: expect.stringMatching(/JSON/) });
    expect(fillFrom('{"kind":"event"}')).toMatchObject({ ok: false, error: expect.stringMatching(/missing/) });
  });
});
