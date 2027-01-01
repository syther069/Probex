import { buttonClasses } from '@/components/ui/Button';
import { listAudit, networkDatabaseReady, type AuditRow } from '@/lib/admin/views';
import type { Activity, Line, OrderRow } from '@/lib/exchange/desk';
import { closedText } from '@/lib/exchange/messages';
import { exchangeActivity, exchangeMarkets } from '@/lib/exchange/server';
import { amountText, exactText, orderName } from '@/lib/exchange/words';
import { withNetwork } from '@/lib/network-selection';
import { listProfiles, type ConsoleProfile } from '@/lib/profile-store';
import type { ReactNode } from 'react';
import { readOrNull } from '../ActionList';
import { AddressLink, ExplorerLink, Pager, Section, Table, Unread, unixTime, when } from '../ConsoleShell';
import { LOG_KINDS, type Ask, type LogKind } from './ask';


/** Rows on one page of a list. */
const ROWS = 100;
const field = 'rounded-xl border border-rule bg-sunken px-3 py-2 text-sm';
const usdc = (raw: bigint | null) => (raw === null ? '' : exactText(raw, 'USDC'));
const RESULT = { yes: 'YES', no: 'NO', cancelled: 'Cancelled' } as const;
const KIND: Record<Line['kind'], string> = {
  matched: 'Trade', merged: 'Turned pairs back into USDC', paid_out: 'Paid out', held: 'Payment kept, because USDC refused it', sent: 'Kept payment sent', proposed: 'Result proposed', disputed: 'Result disputed', final: 'Result final', bond_lost: 'Bond lost', fees_sent: 'Fees sent to the treasury',
};

type Known = { activity: Activity | null; profiles: ConsoleProfile[] | null; names: Map<string, string>; base: string };
const nameOf = (known: Known, wallet: string) => known.profiles?.find((p) => p.address === wallet)?.username ?? null;

function Wallet({ known, wallet }: { known: Known; wallet: string | null }) {
  if (!wallet) return null;
  const name = nameOf(known, wallet);
  return <span className="block min-w-28"><AddressLink base={known.base} network="mainnet" address={wallet} />{name ? <span className="block text-xs text-ink-2">@{name}</span> : null}</span>;
}
function MarketName({ known, id }: { known: Known; id: string | null }) {
  if (!id) return null;
  return <a className="block min-w-48 underline" href={withNetwork(`/market/${id}`, 'mainnet')}>{known.names.get(id) ?? `${id.slice(0, 10)}…`}</a>;
}
const state = (o: OrderRow) => (o.state === 'waiting' ? (o.filled > 0n ? 'Partly filled, the rest waits' : 'Waiting') : o.state === 'done' ? 'Filled' : closedText(o.reason));
const what = (l: Line) => (l.kind === 'matched' ? `${l.buys ? 'Bought' : 'Sold'} ${l.yes ? 'YES' : 'NO'} at ${l.cents}¢` : `${KIND[l.kind]}${l.outcome ? `: ${RESULT[l.outcome]}` : ''}`);

function Orders({ known, orders, title = 'Orders, newest first' }: { known: Known; orders: OrderRow[]; title?: string }) {
  return <Section title={title}>
    <Table head={['Placed (UTC)', 'Order', 'Tokens', 'Filled', 'State', 'Wallet', 'Market']} empty="No orders." rows={orders.map((o) => [
      unixTime(o.placedAt), orderName(o), amountText(o.amount, o.yes ? 'YES' : 'NO'), amountText(o.filled, o.yes ? 'YES' : 'NO'), state(o), <Wallet key="w" known={known} wallet={o.wallet} />, <MarketName key="m" known={known} id={o.market} />,
    ])} />
  </Section>;
}
function Lines({ known, lines, title }: { known: Known; lines: Line[]; title: string }) {
  return <Section title={title}>
    <Table head={['Time (UTC)', 'What', 'Tokens', 'USDC', 'Fee', 'Wallet', 'With', 'Market', 'Transaction']} empty="Nothing yet." rows={lines.map((l) => [
      unixTime(l.at), what(l), l.tokens === null ? '' : amountText(l.tokens, 'tokens'), usdc(l.usdc), l.fee ? usdc(l.fee) : '', <Wallet key="w" known={known} wallet={l.wallet} />, <Wallet key="o" known={known} wallet={l.other} />,
      <MarketName key="m" known={known} id={l.market} />, <ExplorerLink key="t" network="mainnet" kind="tx" value={l.tx} />,
    ])} />
  </Section>;
}

const yesNo = (v: boolean) => (v ? 'Public' : 'Private');
function Profile({ profile: p }: { profile: ConsoleProfile }) {
  const lines: [string, ReactNode][] = [
    ['Account made', `${when(p.createdAt)} UTC`], ['Last change', `${when(p.updatedAt)} UTC`], ['Username', p.username ? `@${p.username}` : 'None'], ['About', p.bio || 'Empty'], ['X', p.xHandle ? `@${p.xHandle}` : 'None'], ['Discord', p.discordName ?? 'None'],
    ['Email, never public', p.email ?? 'None'], ['Shown to others', `Profile ${yesNo(p.visibility.profile)}, positions ${yesNo(p.visibility.positions)}, history ${yesNo(p.visibility.history)}, links ${yesNo(p.visibility.links)}`],
  ];
  return <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">{lines.map(([name, value]) => <div key={name}><dt className="text-xs text-ink-2">{name}</dt><dd className="text-ink [overflow-wrap:anywhere]">{value}</dd></div>)}</dl>;
}

/** One wallet: its profile, its numbers, its orders and everything that happened to it. */
function OneWallet({ known, wallet }: { known: Known; wallet: string }) {
  const profile = known.profiles?.find((p) => p.address === wallet); const a = known.activity; const row = a?.wallets.find((w) => w.wallet === wallet);
  const facts: [string, ReactNode][] = row ? [
    ['First seen', `${unixTime(row.firstAt)} UTC`], ['Last seen', `${unixTime(row.lastAt)} UTC`], ['Orders', `${row.orders}, ${row.waiting} waiting`], ['Trades', row.matches], ['Paid for tokens', usdc(row.bought)], ['Got from sales', usdc(row.sold)], ['Fees', usdc(row.fees)], ['Paid out', usdc(row.paidOut)],
  ] : [];
  return <>
    <h2 className="break-all font-mono text-lg font-semibold">{wallet}</h2>
    <p className="text-sm"><ExplorerLink network="mainnet" kind="address" value={wallet} label="Open on the Arc explorer" /></p>
    <Section title="Profile">{profile ? <Profile profile={profile} /> : <p className="text-sm text-ink-2">{known.profiles ? 'This wallet has no profile.' : 'The profiles could not be read.'}</p>}</Section>
    {a ? <>
      <Section title="On mainnet">{row ? <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">{facts.map(([name, value]) => <div key={name}><dt className="text-xs text-ink-2">{name}</dt><dd className="text-ink">{value}</dd></div>)}</dl>
        : <p className="text-sm text-ink-2">This wallet has done nothing on mainnet yet.</p>}</Section>
      <Orders known={known} orders={a.orders.filter((o) => o.wallet === wallet)} />
      <Lines known={known} lines={a.lines.filter((l) => l.wallet === wallet)} title="Trades and payouts, newest first" />
    </> : <Unread what="What this wallet did" />}
  </>;
}

function Users({ known, ask, href }: { known: Known; ask: Ask; href: (page: number) => string }) {
  const rows = new Map((known.activity?.wallets ?? []).map((w) => [w.wallet as string, w]));
  const all = [...new Set([...rows.keys(), ...(known.profiles ?? []).map((p) => p.address)])].map((wallet) => ({ wallet, row: rows.get(wallet), profile: known.profiles?.find((p) => p.address === wallet) }))
    .filter((u) => !ask.wallet || u.wallet.startsWith(ask.wallet))
    .sort((a, b) => Math.max(b.row?.lastAt ?? 0, Date.parse(b.profile?.createdAt ?? '') / 1_000 || 0) - Math.max(a.row?.lastAt ?? 0, Date.parse(a.profile?.createdAt ?? '') / 1_000 || 0));
  const page = ask.page ?? 1; const shown = all.slice((page - 1) * ROWS, page * ROWS);
  return <Section title={`Wallets (${all.length})`}>
    <Table head={['Wallet', 'Account made (UTC)', 'Orders', 'Waiting', 'Trades', 'Paid', 'Got', 'Last seen on mainnet (UTC)']} empty="No wallets found." rows={shown.map(({ wallet, row, profile }) => [
      <Wallet key="w" known={known} wallet={wallet} />, profile ? when(profile.createdAt) : 'No profile', row?.orders ?? 0, row?.waiting ?? 0, row?.matches ?? 0, usdc(row?.bought ?? 0n), usdc((row?.sold ?? 0n) + (row?.paidOut ?? 0n)), row ? unixTime(row.lastAt) : 'Never',
    ])} />
    <Pager href={href} page={page} full={all.length > page * ROWS} />
    <p className="text-xs text-ink-2">A wallet is here when it placed an order on mainnet or saved a profile. Profiles are the same for both networks. Opening a wallet shows its private fields, and that is written to the log.</p>
  </Section>;
}

type Entry = { at: number; kind: LogKind; who: ReactNode; what: string; detail: ReactNode; market: string | null; tx: string | null; wallet: string | null };
function entriesOf(known: Known, rows: AuditRow[] | null): Entry[] {
  const a = known.activity; const wallet = (w: string | null) => <Wallet key="w" known={known} wallet={w} />;
  const results: Line['kind'][] = ['proposed', 'disputed', 'final', 'bond_lost', 'fees_sent'];
  return [
    ...(a?.orders ?? []).map((o): Entry => ({ at: o.placedAt, kind: 'orders', who: wallet(o.wallet), what: `Order: ${orderName(o)}`, detail: `${amountText(o.amount, o.yes ? 'YES' : 'NO')}. ${state(o)}.`, market: o.market, tx: null, wallet: o.wallet })),
    ...(a?.lines ?? []).map((l): Entry => ({ at: l.at, kind: results.includes(l.kind) ? 'results' : 'trades', who: wallet(l.wallet), what: what(l), detail: [l.tokens === null ? '' : amountText(l.tokens, 'tokens'), usdc(l.usdc), l.fee ? `fee ${usdc(l.fee)}` : ''].filter(Boolean).join(', '), market: l.market, tx: l.tx, wallet: l.wallet })),
    ...(known.profiles ?? []).map((p): Entry => ({ at: Math.floor(Date.parse(p.createdAt) / 1_000), kind: 'accounts', who: wallet(p.address), what: 'Account made', detail: p.username ? `@${p.username}` : 'Without a username', market: null, tx: null, wallet: p.address })),
    ...(rows ?? []).map((r): Entry => ({ at: r.at ? Math.floor(Date.parse(r.at) / 1_000) : 0, kind: 'console', who: <span key="w" className="block min-w-24 break-all font-mono text-xs">{r.actor}</span>, what: r.action, detail: <details><summary className="cursor-pointer">Show</summary><code className="break-all text-xs">{r.payload}</code></details>, market: null, tx: r.txHash, wallet: null })),
  ].sort((x, y) => y.at - x.at);
}

function Log({ known, rows, ask, href }: { known: Known; rows: AuditRow[] | null; ask: Ask; href: (page: number) => string }) {
  const all = entriesOf(known, rows).filter((e) => (!ask.kind || e.kind === ask.kind) && (!ask.wallet || e.wallet?.startsWith(ask.wallet)) && (!ask.market || e.market === ask.market));
  const page = ask.page ?? 1;
  return <Section title={`Everything, newest first (${all.length})`}>
    <Table head={['Time (UTC)', 'What', 'Who', 'Details', 'Market', 'Transaction']} empty="Nothing yet." rows={all.slice((page - 1) * ROWS, page * ROWS).map((e) => [
      unixTime(e.at), e.what, e.who, e.detail, <MarketName key="m" known={known} id={e.market} />, e.tx ? <ExplorerLink key="t" network="mainnet" kind="tx" value={e.tx} /> : '',
    ])} />
    <Pager href={href} page={page} full={all.length > page * ROWS} />
  </Section>;
}

function Filter({ base, view, ask, markets }: { base: string; view: '/trades' | '/users' | '/audit'; ask: Ask; markets: Map<string, string> }) {
  return <form method="get" action={`${base}${view}`} className="flex flex-wrap gap-2">
    <input type="hidden" name="net" value="mainnet" />
    <input name="wallet" defaultValue={ask.wallet ?? ''} placeholder="Wallet or its start (0x…)" aria-label="Wallet" className={`${field} min-w-0 flex-1`} />
    {view === '/users' ? null : <select name="market" defaultValue={ask.market ?? ''} aria-label="Market" className={`${field} max-w-full sm:max-w-72`}><option value="">All markets</option>{[...markets].map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>}
    {view === '/audit' ? <select name="kind" defaultValue={ask.kind ?? ''} aria-label="Kind" className={field}><option value="">Everything</option>{Object.entries(LOG_KINDS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select> : null}
    <button className={buttonClasses('secondary', 'md')}>Filter</button>
  </form>;
}

/** The people on mainnet and what they did: the lists of wallets, of trades, and the log. Everything here is only read. */
export default async function People({ base, view, ask }: { base: string; view: '/trades' | '/users' | '/audit'; ask: Ask }) {
  const [activity, markets, profiles, rows] = await Promise.all([
    readOrNull('mainnet activity', exchangeActivity), readOrNull('mainnet markets', exchangeMarkets), readOrNull('profiles', () => listProfiles()),
    view === '/audit' && networkDatabaseReady('mainnet') ? readOrNull('audit log', () => listAudit('mainnet')) : null,
  ]);
  const known: Known = { base, activity, profiles, names: new Map((markets ?? []).map((m) => [m.id as string, m.question])) };
  const keep = new URLSearchParams({ net: 'mainnet', ...(ask.wallet ? { wallet: ask.wallet } : {}), ...(ask.market ? { market: ask.market } : {}), ...(ask.kind ? { kind: ask.kind } : {}) });
  const href = (page: number) => `${base}${view}?${keep}${page > 1 ? `&page=${page}` : ''}`;
  if (ask.one && ask.wallet) return <OneWallet known={known} wallet={ask.wallet} />;
  const mine = <T extends { wallet: string | null; market: string | null }>(all: T[]) => all.filter((x) => (!ask.wallet || x.wallet?.startsWith(ask.wallet)) && (!ask.market || x.market === ask.market));
  return <>
    <Filter base={base} view={view} ask={ask} markets={known.names} />
    {!activity ? <Unread what="What people did on mainnet" /> : null}
    {activity && !activity.known ? <p role="status" className="text-sm text-warning">The newest events on Arc are still being read, so something can be missing. Reload in a minute.</p> : null}
    {activity && !(activity.allOrders && activity.allEvents) ? <p role="status" className="text-sm text-warning">Only the newest 500 orders and 500 events are here.</p> : null}
    {!profiles && view !== '/trades' ? <p role="status" className="text-sm text-warning">The profiles could not be read, so names and account times are missing.</p> : null}
    {view === '/users' ? <Users known={known} ask={ask} href={href} /> : view === '/audit' ? <Log known={known} rows={rows} ask={ask} href={href} />
      : activity ? <><Lines known={known} lines={mine(activity.lines).filter((l) => l.kind === 'matched')} title="Trades, newest first" /><Orders known={known} orders={mine(activity.orders)} /></> : null}
  </>;
}
