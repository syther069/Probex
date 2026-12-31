import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { zeroAddress, type Hex } from 'viem';
import type { ArcMarket, ArcState, Role } from '@/lib/exchange/console';

/** The mainnet console as the owner sees it. The state is put in by hand; reading and sending are in exchange-console.test.ts. */
const EXCHANGE = `0x${'e5'.repeat(20)}` as const; const ME = `0x${'a1'.repeat(20)}` as const;
const h = vi.hoisted(() => ({ wallet: null as string | null, open: true, site: 'testnet', arbiterFrom: undefined as number | undefined, client: {} as object, fetch: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {} }), usePathname: () => '/' }));
vi.mock('@/lib/admin/guard', () => ({ requireAdminSession: async () => ({ config: { slug: 'console' }, session: { passkeyId: 'p', expiresAt: new Date(1.8e12) }, store: { listPasskeys: async () => [], recentEvents: async () => [] } }) }));
vi.mock('wagmi', () => ({ useAccount: () => ({ address: h.wallet ?? undefined }), usePublicClient: () => h.client, useWalletClient: () => ({ data: h.wallet ? {} : undefined }) }));
vi.mock('@/hooks/useWallet', () => ({ useWallet: () => ({ isWrongNetwork: false, switchChain() {} }) }));
vi.mock('@/components/network/NetworkProvider', () => ({ useNetwork: () => ({ network: h.site, config: { name: 'Arc Testnet' } }) }));
vi.mock('@/components/wallet/WalletModal', () => ({ default: () => null }));
vi.mock('@/components/network/TradeNetwork', () => ({
  MarketNetwork: ({ children }: { children: ReactNode }) => children,
  useTradeNetwork: () => ({ id: 'mainnet', chain: { id: 5042, name: 'Arc' }, exchange: `0x${'e5'.repeat(20)}`, usdc: `0x36${'0'.repeat(38)}`, local: false }),
}));
vi.mock('@/lib/networks', async (original) => {
  const real = await original<typeof import('@/lib/networks')>();
  return { ...real, pagesOpen: (c: { id: string }) => (c.id === 'mainnet' ? h.open : true), getNetwork: (id: 'testnet' | 'mainnet') => ({ ...real.getNetwork(id), ...(id === 'mainnet' && h.open ? { exchange: `0x${'e5'.repeat(20)}` } : {}) }) };
});

import Advice from '@/app/probex-console-internal/exchange/Advice';
import { ForecastLine } from '@/app/probex-console-internal/exchange/Forecasts';
import Controls from '@/app/probex-console-internal/exchange/Controls';
import { Ruling } from '@/app/probex-console-internal/exchange/MarketItem';
import Markets, { ExactMarket } from '@/app/probex-console-internal/exchange/Markets';
import PayOut from '@/app/probex-console-internal/exchange/PayOut';
import { ConsoleState } from '@/app/probex-console-internal/exchange/useConsole';
import Settlement from '@/app/probex-console-internal/exchange/Settlement';
import ControlsPage from '@/app/probex-console-internal/controls/page';
import CreationPage from '@/app/probex-console-internal/creation/page';
import HomePage from '@/app/probex-console-internal/page';
import SettlementPage from '@/app/probex-console-internal/settlement/page';
import { readMarket } from '@/lib/exchange/types';
import { marketJson, MARKET } from './fixtures/exchange';
import { streamedHtml } from './helpers/server-tree';

const T = marketJson() as { closeTime: number; cancelTime: number; disputeWindow: number; question: string };
const market = (over: Partial<ArcMarket> = {}): ArcMarket => ({ closeTime: T.closeTime, cancelTime: T.cancelTime, disputeWindow: T.disputeWindow, proposedAt: 0, bondHeldAt: 0, status: 'open', outcome: null, locked: 10_000_000n, bond: 50_000_000n, disputer: zeroAddress, paused: false, ...over });
const arc = (m: ArcMarket, over: Partial<ArcState> = {}): ArcState => ({
  now: T.closeTime, block: 9n, paused: false, limits: { order: 100_000_000n, market: 500_000_000n, total: 1_000_000_000n }, raise: null, treasury: ME, newTreasury: null,
  money: { held: 10_000_000n, owed: 10_000_000n, locked: 10_000_000n, bonds: 0n, kept: 0n, fees: 0n }, markets: new Map([[MARKET as Hex, m]]), ...over,
});
const sent = { markets: [marketJson()] };
/** Text with "|" between elements, and the buttons. */
function look(node: ReactNode, state?: ArcState, roles: Role[] = [], ids: Hex[] = [MARKET]) {
  const client = new QueryClient();
  if (state) client.setQueryData(['exchange-console', 'arc', EXCHANGE, ids], state);
  if (h.wallet) client.setQueryData(['exchange-console', 'roles', EXCHANGE, h.wallet], roles);
  if (h.wallet && h.arbiterFrom !== undefined) client.setQueryData(['exchange-console', 'arbiter-from', EXCHANGE, h.wallet], h.arbiterFrom);
  const html = renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
  return { html, text: html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|'), buttons: [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1].replace(/<[^>]+>/g, '')).filter(Boolean) };
}
const queue = (m: ArcMarket, roles: Role[] = [], over: Partial<ArcState> = {}, advice: Record<string, ReactNode> = {}) => look(<Settlement sent={sent} advice={advice} />, arc(m, over), roles);

beforeEach(() => { h.wallet = ME; h.open = true; h.site = 'testnet'; h.fetch.mockReset(); vi.stubGlobal('fetch', h.fetch); vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet'); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('while the exchange is closed', () => {
  it('every view says so, has nothing to press and asks nobody', async () => {
    h.open = false;
    h.client = new Proxy({}, { get() { throw new Error('Arc was asked'); } });
    for (const page of [SettlementPage, ControlsPage, CreationPage]) {
      const html = await streamedHtml(await page({ searchParams: Promise.resolve({ net: 'mainnet' }) }));
      expect(html).toContain('is not open yet, so there is nothing to show or to sign here.');
      expect(html).not.toMatch(/<button|<select|<input/);
    }
    const home = await streamedHtml(await HomePage({ searchParams: Promise.resolve({ net: 'mainnet' }) }));
    expect(home).toContain('is not open yet'); expect(home).toContain('Recent sign-in activity');
    expect(h.fetch).not.toHaveBeenCalled();
    h.client = {};
  });
});

describe('the settlement list', () => {
  it('offers a result only to the PROPOSER, with nothing chosen', () => {
    const { text, html } = queue(market(), ['PROPOSER']);
    expect(text).toContain('Needs you now (1)'); expect(text).toContain(T.question); expect(text).toMatch(/The last moment for a result is/);
    expect(html).toMatch(/<option value="" selected="">Choose<\/option>/);
    expect(html).not.toMatch(/Propose (YES|NO|Cancelled)/);
  });
  it('names the missing role instead of a button that fails', () => {
    const { text, buttons } = look(<Controls sent={sent} health={null} />, arc(market({ status: 'none' }), { now: T.closeTime - 90_000 }), ['PROPOSER']);
    expect(text).toContain('Pause all matches: needs the PAUSER role, which your connected wallet does not have.');
    expect(buttons.filter((b) => /Pause|Resume|Lower/.test(b))).toEqual([]);
  });
  it('explains the bar of the site when the site itself shows the other network', () => {
    expect(queue(market()).text).toContain('The bar at the top of the site is about Arc Testnet, which the site shows now. For this console your wallet belongs on Arc.');
    h.site = 'mainnet';
    expect(queue(market()).text).not.toContain('The bar at the top');
  });
  it('asks for a wallet when none is connected', () => {
    h.wallet = null;
    const { text, buttons } = look(<Controls sent={sent} health={null} />, arc(market()));
    expect(text).toContain('Pause all matches: connect the wallet with the PAUSER role first.'); expect(buttons).toContain('Connect wallet');
  });
  it('warns loudly when the source says something else than the proposal', () => {
    const advice = (answer: 'YES' | 'NO' | null) => ({ [MARKET]: <Advice id={MARKET} readAt="2026-12-29T10:00:00Z" reading={{ answer, value: null, sourceUrl: 'https://www.bls.gov/', reason: 'Read.' }} /> });
    const proposed = market({ status: 'proposed', outcome: 'yes', proposedAt: T.closeTime });
    expect(queue(proposed, [], {}, advice('NO')).html).toMatch(/role="alert"[^>]*>The proposal looks wrong\. The source says NO, and YES is proposed\. Without a dispute it becomes final\./);
    expect(queue(proposed, [], {}, advice('NO')).text).toContain('dispute(bytes32 marketId)');
    expect(queue(proposed, [], {}, advice('YES')).text).toContain('The proposed result matches the source.');
    expect(queue(proposed, [], {}, advice(null)).text).toContain('Compare the proposed result with the source yourself');
    // Advice is never a choice.
    expect(queue(market(), ['PROPOSER'], {}, advice('NO')).html).toMatch(/<option value="" selected="">Choose/);
  });
  it('offers a ruling only from its time on, and shows the call for a Safe with that time', () => {
    const disputed = market({ status: 'disputed', outcome: 'yes', proposedAt: T.closeTime }); const ends = T.closeTime + T.disputeWindow;
    const at = (now: number, from?: number) => { h.arbiterFrom = from; const r = queue(disputed, ['ARBITER'], { now }); return r; };
    const early = at(ends - 1, 0);
    expect(early.text).toContain('Waiting, nothing to do yet (1)'); expect(early.text).toMatch(/The arbiter can rule\|? ?\|?in 1m/); expect(early.text).toContain('Without a ruling anyone can cancel it');
    expect(at(ends, 0).text).toContain('Needs you now (1)');
    // What stands below the choice, once a result is chosen.
    const chosen = (now: number, roles: Role[], from: number | null | undefined) => look(<ConsoleState ids={[MARKET]}><Ruling row={{ id: MARKET, words: null, market: disputed, stage: 'disputed' }} outcome="no" now={now} roles={roles} from={from} /></ConsoleState>, arc(disputed, { now }), roles);
    const before = chosen(ends - 1, ['ARBITER'], 0);
    expect(before.text).toContain('rule(bytes32 marketId, uint8 outcome)'); expect(before.text).toContain('Arc refuses it before'); expect(before.buttons).not.toContain('Rule NO');
    expect(chosen(ends, ['ARBITER'], 0).buttons).toContain('Rule NO');
    const named = chosen(ends, ['ARBITER'], ends + 100); expect(named.buttons).not.toContain('Rule NO'); expect(named.text).toMatch(/named as an arbiter not long ago\. It can rule from .* UTC/);
    expect(chosen(ends + 100, ['ARBITER'], ends + 100).buttons).toContain('Rule NO');
    // Not read yet: no button. Not readable: the checks before the signature decide.
    expect(chosen(ends, ['ARBITER'], undefined).buttons).not.toContain('Rule NO'); expect(chosen(ends, ['ARBITER'], null).buttons).toContain('Rule NO');
    expect(chosen(ends, ['PROPOSER'], undefined).text).toContain('does not have the ARBITER role');
  });
  it('lets anyone finalize and cancel, and lists an unused market apart', () => {
    expect(queue(market({ status: 'proposed', outcome: 'no', proposedAt: T.closeTime }), [], { now: T.closeTime + T.disputeWindow }).buttons).toContain('Finalize');
    const late = queue(market(), [], { now: T.cancelTime });
    expect(late.buttons).toContain('Cancel this market'); expect(late.text).toContain('makes every token pay 0.50 USDC');
    const unused = queue(market({ status: 'none', closeTime: 0, cancelTime: 0, locked: 0n }), [], { money: { held: 0n, owed: 0n, locked: 0n, bonds: 0n, kept: 0n, fees: 0n } });
    expect(unused.text).toContain('Nothing to do: ended without a trade (1)'); expect(unused.buttons.filter((b) => !/Show it/.test(b))).toEqual([]);
  });
  it('never says that there is no market when it does not know', () => {
    const empty = arc(market(), { markets: new Map() });
    const list = look(<Markets base="/c" sent={null} health={null} />, empty, ['PROPOSER'], []).text; expect(list).not.toMatch(/No market is on the list|\(0\)/); expect(list).toContain('Which markets are on the list is not known');
    const controls = look(<Controls sent={null} health={null} />, empty, ['PAUSER'], []).text; expect(controls).not.toContain('No market is open for matches now'); expect(controls).toContain('Which markets there are is not known');
    expect(look(<Settlement sent={null} advice={{}} />, empty, [], []).text).not.toContain('A market appears here as soon as');
    // With an answer it does know.
    expect(look(<Controls sent={{ markets: [] }} health={null} />, empty, ['PAUSER'], []).text).toContain('No market is open for matches now');
  });
  it('still lists the state when the server is off, and says that the question is not known', () => {
    const { text } = look(<Settlement sent={null} advice={{}} />, arc(market(), { markets: new Map() }), [], []);
    expect(text).toContain('The exchange server does not answer, and this browser never got its markets.'); expect(text).toContain('by its id');
  });
});

describe('while a reading that failed is tried again', () => {
  /** What react-query has then: no data, and "pending" once more. */
  const tried = (client: QueryClient, queryKey: unknown[]) => client.getQueryCache().build(client, { queryKey }).setState({ status: 'pending', fetchStatus: 'fetching', errorUpdateCount: 1, dataUpdatedAt: 0 });
  const render = (node: ReactNode, set: (client: QueryClient) => void, state?: ArcState) => { const client = new QueryClient(); set(client); if (state) client.setQueryData(['exchange-console', 'arc', EXCHANGE, [MARKET]], state); return renderToStaticMarkup(<QueryClientProvider client={client}>{state ? <ConsoleState ids={[MARKET]}>{node}</ConsoleState> : node}</QueryClientProvider>).replace(/<[^>]+>/g, '|'); };
  it('the payout panel stays, so a click on it is not lost', () => {
    const text = render(<Settlement sent={sent} advice={{}} />, (client) => {
      client.setQueryData(['exchange-console', 'arc', EXCHANGE, [MARKET]], arc(market({ status: 'final', outcome: 'yes' })));
      tried(client, ['exchange-console', 'waiting', MARKET, '10000000']);
    });
    expect(text).not.toContain('Reading who still waits'); expect(text).toContain('The exchange server does not answer, so it does not pay now.'); expect(text).toContain('Find the wallets on Arc');
  });
  it('the wallets found on Arc are asked again when a part of them is paid', () => {
    const ann = `0x${'b1'.repeat(20)}`; const wallets = Array.from({ length: 70 }, (_, i) => `0x${String(i + 1).padStart(40, '0')}`);
    // 120 were found; 50 are paid, and what is locked went down.
    const text = render(<PayOut id={MARKET} outcome="yes" locked={70_000_000n} />, (client) => {
      tried(client, ['exchange-console', 'waiting', MARKET, '70000000']);
      client.setQueryData(['exchange-console', 'found', MARKET], { seen: [...wallets, ann], next: null });
      client.setQueryData(['exchange-console', 'found-waiting', MARKET, '70000000', 71], { wallets, amounts: wallets.map(() => 1_000_000n), due: 70_000_000n, whole: true });
    }, arc(market({ status: 'final', outcome: 'yes', locked: 70_000_000n })));
    expect(text).toContain('70 wallets wait for 70.00 USDC.'); expect(text).toContain('Pay the next 50 of 70 wallets');
  });
  it('the page still says that Arc does not answer', () => {
    expect(render(<Controls sent={sent} health={null} />, (client) => tried(client, ['exchange-console', 'arc', EXCHANGE, [MARKET]]))).toContain('Arc does not answer, so no state is shown.');
  });
});

describe('before the exchange server answers', () => {
  it('the owner can already pause, and lower the limits', () => {
    const { text, buttons } = look(<Controls />, arc(market(), { markets: new Map(), now: 1 }), ['PAUSER'], []);
    expect(buttons).toContain('Pause all matches'); expect(text).toContain('Limits'); expect(text).toContain('Asking the exchange server');
    expect(text).not.toContain('Does not answer');
  });
});

describe('USDC that the list does not explain', () => {
  it('is said loudly in the settlement list and in the controls', () => {
    const less = arc(market({ locked: 4_000_000n }));
    for (const node of [<Settlement key="s" sent={sent} advice={{}} />, <Controls key="c" sent={sent} health={null} />]) {
      const { text, buttons } = look(node, less);
      expect(text).toContain('6.00 USDC are locked in markets that are not on this list.'); expect(buttons).toContain('Find these markets on Arc');
    }
    expect(look(<Settlement sent={sent} advice={{}} />, arc(market())).text).not.toContain('not on this list.');
  });
});

describe('the markets page', () => {
  const health = { chainId: 5042, exchange: EXCHANGE, operator: ME, historyAge: 3, marketRequests: true };
  const page = (m: ArcMarket, roles: Role[], over: object = {}) => look(<Markets base="/c" sent={sent} health={{ ...health, ...over }} />, arc(m), roles);
  it('has the form only for the PROPOSER, on a server that takes markets', () => {
    const mine = page(market(), ['PROPOSER']);
    expect(mine.text).toContain('Question'); expect(mine.text).toContain('(UTC)'); expect(mine.buttons).toContain('Check this market');
    expect(mine.text).toContain('can never be changed');
    expect(page(market(), ['PAUSER']).text).toContain('Adding a market needs the PROPOSER role, which your connected wallet does not have.');
    expect(page(market(), ['PAUSER']).buttons).not.toContain('Check this market');
    expect(page(market(), ['PROPOSER'], { marketRequests: false }).text).toContain('EXCHANGE_MARKET_REQUESTS');
    expect(page(market(), ['PROPOSER'], { marketRequests: false }).buttons).not.toContain('Check this market');
    expect(look(<Markets base="/c" sent={null} health={null} />, arc(market()), ['PROPOSER']).buttons).not.toContain('Check this market');
  });
  it('shows the AI forecast of each market, or the button that makes it, only where the server says so', () => {
    const line = (props: object) => look(<ForecastLine base="/console" id={MARKET} summary={null} agents={3} problem={null} {...props} />);
    expect(line({})).toMatchObject({ text: expect.stringMatching(/no AI forecast yet/), buttons: ['Make the AI forecast'] });
    expect(line({ problem: 'Mainnet has no database of its own' })).toMatchObject({ text: expect.stringMatching(/no AI forecast.*database/), buttons: [] });
    const summary = { probability: 62, confidence: 60, prediction: 'YES', agreement: { agree: 2, total: 3, family: 'Grok' } };
    expect(line({ summary })).toMatchObject({ text: expect.stringMatching(/62% YES.*2 of 3 agents agree/), buttons: [] });
    expect(line({ summary: { ...summary, agreement: { ...summary.agreement, total: 2 } } }).buttons).toEqual(['Ask the missing agents']);
    // Not read is not the same as none.
    expect(line({ summary: undefined })).toMatchObject({ text: expect.stringMatching(/could not be read/), buttons: [] });
    const page = look(<Markets base="/console" sent={sent} health={{ marketRequests: true } as never} advice={{ [MARKET]: <i>FORECAST</i> }} />, arc(market({ status: 'none' })), ['PROPOSER']);
    expect(page.text).toContain('FORECAST');
  });
  it('offers to hide a market only before its first match', () => {
    expect(page(market({ status: 'none', closeTime: 0, cancelTime: 0, locked: 0n }), ['PROPOSER']).buttons).toContain('Hide this market');
    const traded = page(market(), ['PROPOSER']);
    expect(traded.buttons).not.toContain('Hide this market'); expect(traded.text).toContain('It had a match, so it stays on the list. It can be paused under |Controls|.');
  });
  it('shows everything that is signed, word for word', () => {
    const { category, question, rule, ifUnclear, sourceName, sourceUrl, tradingEnds, closeTime, cancelTime, disputeWindow, bond } = readMarket(marketJson());
    const { text } = look(<ExactMarket draft={{ category, question, rule, ifUnclear, sourceName, sourceUrl, tradingEnds, closeTime, cancelTime, disputeWindow, bond }} feeBps={100} now={closeTime - 86_400} />);
    expect(text).toContain(MARKET); expect(text).toContain('Probex market terms, version 1'); expect(text).toContain(rule); expect(text).toContain('50.00 USDC'); expect(text).toContain('1%');
    expect(text).toContain('These words, times and numbers can never be changed.');
    expect(text).toMatch(/The last moment for a result/);
  });
});

describe('controls', () => {
  const health = { chainId: 5042, exchange: EXCHANGE, operator: ME, historyAge: 3, marketRequests: true };
  it('has both buttons while the state is not known', () => {
    const { text, buttons } = look(<Controls sent={sent} health={health} />, undefined, ['PAUSER']);
    expect(text).toContain('Now: |Unknown'); expect(buttons).toEqual(expect.arrayContaining(['Pause all matches', 'Resume all matches', 'Pause', 'Resume']));
  });
  it('has one of them when it is', () => {
    const { buttons } = look(<Controls sent={sent} health={health} />, arc(market({ status: 'none' }), { now: 1, paused: true }), ['PAUSER']);
    expect(buttons).toContain('Resume all matches'); expect(buttons).not.toContain('Pause all matches');
  });
  it('offers a next step for USDC that was refused, and only then', () => {
    const kept = arc(market(), { money: { held: 12_000_000n, owed: 12_000_000n, locked: 10_000_000n, bonds: 0n, kept: 2_000_000n, fees: 0n } });
    expect(look(<Controls sent={sent} health={health} />, kept).text).toContain('2.00 USDC are kept, because USDC refused the payment.');
    expect(look(<Controls sent={sent} health={health} />, arc(market())).text).not.toContain('because USDC refused the payment');
  });
  it('says how many wallets may trade, when the server tells', () => {
    const said = (tradingWallets?: number | null) => look(<Controls sent={sent} health={{ ...health, tradingWallets }} />, arc(market())).text;
    expect(said(3)).toContain('3 wallets may trade.'); expect(said(1)).toContain('1 wallet may trade.'); expect(said(null)).toContain('Every wallet may trade.');
    expect(said(undefined)).not.toContain('may trade');
  });
  it('says loudly when the exchange holds less than it owes, or the server is not right', () => {
    const short = arc(market(), { money: { held: 1_000_000n, owed: 3_500_000n, locked: 3_500_000n, bonds: 0n, kept: 0n, fees: 0n } });
    expect(look(<Controls sent={sent} health={health} />, short).text).toContain('The exchange holds 2.50 USDC less than it owes.');
    expect(look(<Controls sent={sent} health={null} />, short).text).toContain('Does not answer');
    expect(look(<Controls sent={sent} health={{ ...health, chainId: 1 }} />, short).text).toContain('Is for another exchange');
    expect(look(<Controls sent={sent} health={{ ...health, historyAge: 7_200 }} />, short).text).toContain('Its history was 2 hours old. It could not read Arc in that time.');
  });
});

it('reads the server as far as it answers, and nothing of an answer that is not right', async () => {
  vi.stubEnv('NODE_ENV', 'development'); vi.stubEnv('NEXT_PUBLIC_EXCHANGE_LOCAL', 'true'); vi.stubEnv('EXCHANGE_LOCAL_URL', 'http://127.0.0.1:8797');
  const { exchangeForConsole } = await import('@/lib/exchange/server');
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  const health = { chainId: 5042, exchange: EXCHANGE, operator: ME, historyAge: null, marketRequests: true };
  h.fetch.mockImplementation(async (url: string) => Response.json(url.endsWith('/health') ? health : sent));
  expect(await exchangeForConsole()).toEqual({ markets: sent, health });
  h.fetch.mockImplementation(async (url: string) => (url.endsWith('/health') ? Promise.reject(new Error('off')) : Response.json({ markets: [{ ...marketJson(), question: 'Another question?' }] })));
  expect(await exchangeForConsole()).toEqual({ markets: null, health: null });
  quiet.mockRestore();
});

it('has no server route and never reloads by itself', () => {
  for (const f of ['Controls', 'ExchangeView', 'MarketItem', 'PayOut', 'Settlement', 'Sign', 'useConsole', 'Advice', 'Markets']) {
    const code = readFileSync(`src/app/probex-console-internal/exchange/${f}.tsx`, 'utf8');
    expect(code).not.toMatch(/\/actions\/|router\.refresh|getSql|PRIVATE_KEY/);
  }
});
