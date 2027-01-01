import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({ activity: vi.fn(), markets: vi.fn(), profiles: vi.fn(), log: vi.fn(), messages: vi.fn(), console: {} as Record<string, unknown> }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {} }), usePathname: () => '/' }));
vi.mock('@/lib/exchange/server', async (original) => ({ ...(await original<object>()), exchangeActivity: h.activity, exchangeMarkets: h.markets, supportMessages: h.messages }));
vi.mock('@/lib/profile-store', () => ({ listProfiles: h.profiles }));
vi.mock('@/lib/admin/views', async (original) => ({ ...(await original<object>()), listAudit: h.log, networkDatabaseReady: () => true }));
vi.mock('@/lib/admin/guard', () => ({ requireAdminSession: async () => ({ config: { slug: 'console' }, session: { passkeyId: 'p' } }) }));
vi.mock('@/app/probex-console-internal/exchange/useConsole', () => ({ useConsole: () => h.console }));
import { askOf } from '@/app/probex-console-internal/exchange/ask';
import FundMarket from '@/app/probex-console-internal/exchange/FundMarket';
import People from '@/app/probex-console-internal/exchange/People';
import SupportPage from '@/app/probex-console-internal/support/page';
import { readActivity } from '@/lib/exchange/desk';
import { readMarket } from '@/lib/exchange/types';
import { marketJson, MARKET } from './fixtures/exchange';
import { streamedHtml } from './helpers/server-tree';

const A = `0x${'a1'.repeat(20)}`; const B = `0x${'b2'.repeat(20)}`; const C = `0x${'c3'.repeat(20)}`; const TX = `0x${'dd'.repeat(32)}`; const AT = 1_798_800_000;
const wallet = (w: string, over = {}) => ({ wallet: w, firstAt: AT, lastAt: AT + 60, orders: 1, waiting: 0, matches: 1, bought: '2400000', sold: '0', fees: '24000', paidOut: '0', ...over });
const line = (w: string, other: string, over = {}) => ({ kind: 'matched', at: AT + 60, tx: TX, market: MARKET, wallet: w, other, buys: true, yes: true, cents: 60, tokens: '4000000', usdc: '2400000', fee: '0', outcome: null, ...over });
const order = (w: string, over = {}) => ({ hash: TX, market: MARKET, wallet: w, buy: true, yes: true, priceCents: 60, amount: '4000000', filled: '4000000', state: 'done', reason: null, placedAt: AT, expiry: AT + 900, ...over });
const activity = { wallets: [wallet(A), wallet(B)], orders: [order(A), order(B, { yes: false, priceCents: 40, state: 'waiting', filled: '0' })], lines: [line(A, B), line(B, A, { yes: false, cents: 40, fee: '16000' }), { ...line(A, B), kind: 'proposed', wallet: null, other: null, buys: null, yes: null, cents: null, tokens: null, usdc: null, fee: null, outcome: 'yes' }], allOrders: true, allEvents: true, known: true, now: AT + 99 };
const profile = (address: string, over = {}) => ({ address, username: 'ana', bio: 'hello', avatarUrl: null, xHandle: 'ana_x', discordName: null, email: 'ana@example.com', visibility: { profile: true, positions: false, history: false, links: false }, createdAt: '2026-12-30T10:00:00.000Z', updatedAt: '2026-12-31T10:00:00.000Z', ...over });
const text = async (node: ReactNode) => (await streamedHtml(node)).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
const people = async (view: '/users' | '/trades' | '/audit', search = {}, one = false) => text(await People({ base: '/console', view, ask: { ...askOf(search), ...(one ? { one } : {}) } }));
beforeEach(() => {
  h.activity.mockResolvedValue(readActivity(activity)); h.markets.mockResolvedValue([readMarket(marketJson())]); h.profiles.mockResolvedValue([profile(A), profile(C, { username: null })]);
  h.log.mockResolvedValue([{ id: '1', at: '2026-12-31T12:00:00Z', actor: 'passkey', action: 'forecast.make', payloadHash: 'x', payload: '{}', txHash: null }]);
});

describe('the people on mainnet', () => {
  it('has wallets that traded and accounts that never did, with the time they were made', async () => {
    const t = await people('/users');
    expect(t).toContain('Wallets (3)'); expect(t).toContain('@ana'); expect(t).toContain('2026-12-30 10:00'); expect(t).toContain('No profile'); expect(t).toContain('Never');
    expect(t).not.toContain('ana@example.com');
    expect(await people('/users', { q: '0xb2' })).toContain('Wallets (1)');
  });
  it('shows everything of one wallet and only of it', async () => {
    const t = await people('/users', { wallet: A }, true);
    for (const part of ['ana@example.com', 'hello', '@ana_x', 'Profile Public, positions Private', '1, 0 waiting', 'Bought YES at 60¢', '2.40 USDC']) expect(t).toContain(part);
    expect(t).not.toContain('Bought NO at 40¢');
  });
  it('lists both sides of each match and every order, narrowed by wallet', async () => {
    const t = await people('/trades'); for (const part of ['Bought YES at 60¢', 'Bought NO at 40¢', '0.016 USDC', 'Buy NO at 40¢', 'Waiting']) expect(t).toContain(part); expect(t).not.toContain('Result proposed');
    const one = await people('/trades', { trader: B }); expect(one).not.toContain('Bought YES at 60¢'); expect(one).toContain('Bought NO at 40¢');
  });
  it('puts orders, trades, results, new accounts and the console into one log, newest first', async () => {
    const t = await people('/audit'); expect(t).toContain('newest first (8)');
    for (const part of ['Order: |', 'Result proposed: YES', 'Account made', 'forecast.make']) expect(t.replace('Order: Buy', 'Order: |Buy')).toContain(part);
    expect(await people('/audit', { kind: 'results' })).toContain('newest first (1)'); expect(await people('/audit', { kind: 'nonsense' })).toContain('newest first (8)');
  });
  it('says what could not be read instead of showing an empty list', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.activity.mockRejectedValue(new Error('down')); h.profiles.mockRejectedValue(new Error('down'));
    const t = await people('/users'); expect(t).toContain('What people did on mainnet could not be read'); expect(t).toContain('The profiles could not be read'); quiet.mockRestore();
    h.activity.mockResolvedValue({ ...readActivity(activity), known: false, allOrders: false }); const half = await people('/trades');
    expect(half).toContain('something can be missing'); expect(half).toContain('Only the newest 500');
  });
});

describe('the fund button', () => {
  const show = (over: object) => { h.console = { account: A, roles: ['PROPOSER'], clients: {}, reader: {}, busy: false, ...over }; return renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><FundMarket base="/c" market={readMarket(marketJson())} /></QueryClientProvider>); };
  it('is there for the PROPOSER wallet and for no other', () => {
    expect(show({})).toMatch(/<button[^>]*>Fund this market<\/button>/);
    expect(show({ roles: ['PAUSER', 'ADMIN'] })).not.toContain('<button'); expect(show({ roles: [] })).toContain('PROPOSER'); expect(show({ account: undefined })).toBe(''); expect(show({ roles: undefined })).toBe('');
  });
});

describe('the messages of visitors', () => {
  const message = { id: 3, at: AT, kind: 'problem', network: 'mainnet', message: '<b>Hi</b>\nthere', contact: '', wallet: A, link: 'https://evil.example', done: false };
  const page = async (search = {}) => streamedHtml(await SupportPage({ searchParams: Promise.resolve({ net: 'mainnet', ...search }) }));
  it('are shown as plain text, never as a link, the open ones first', async () => {
    h.messages.mockResolvedValue([message, { ...message, id: 2, message: 'old one', done: true }]);
    const html = await page(); expect(html).toContain('&lt;b&gt;Hi&lt;/b&gt;'); expect(html).not.toContain('href="https://evil.example'); expect(html).not.toContain('old one'); expect(html).toContain('Mark as done');
    const all = await page({ show: 'all' }); expect(all).toContain('old one'); expect(all).toContain('Open again');
  });
  it('says when they cannot be read', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {}); h.messages.mockRejectedValue(new Error('x')); expect(await page()).toContain('The messages could not be read'); quiet.mockRestore();
  });
});
