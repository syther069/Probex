import { Suspense } from 'react';
import { buttonClasses } from '@/components/ui/Button';
import { requireAdminSession } from '@/lib/admin/guard';
import { addressParam, consoleNetwork, listTrades, networkDatabaseReady, pageParam, PAGE_SIZE, usdcParam, type TradeFilter } from '@/lib/admin/views';
import { buildNetwork } from '@/lib/network-selection';
import type { NetworkId } from '@/lib/networks';
import { readOrNull } from '../ActionList';
import { AddressLink, ConsoleShell, ExplorerLink, Loading, NotConfigured, Pager, Section, shares, Table, Unread, usdc, when } from '../ConsoleShell';
import { askOf } from '../exchange/ask';
import ExchangeView, { onExchange } from '../exchange/ExchangeView';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const field = 'rounded-xl border border-rule bg-sunken px-3 py-2 text-sm';
const DAYS = [1, 7, 30] as const;

async function Trades({ base, network, filter, page, href }: { base: string; network: NetworkId; filter: TradeFilter; page: number; href: (page: number) => string }) {
  const trades = await readOrNull('trades', () => listTrades(network, { ...filter, page }));
  if (!trades) return <Unread what="The trades" />;
  return <Section title="Trades, newest first">
    <Table head={['Time (UTC)', 'Trade', 'Side', 'USDC', 'Shares', 'Wallet', 'Market', 'Transaction']} empty="No trades match."
      rows={trades.map((t) => [when(t.at), t.kind, t.side ?? '', usdc(t.usdcRaw), shares(t.tokensRaw),
        <AddressLink key="w" base={base} network={network} address={t.trader} />,
        <span key="m" className="block min-w-56">{t.question ?? <ExplorerLink network={network} kind="address" value={t.market} />}</span>,
        <ExplorerLink key="t" network={network} kind="tx" value={t.txHash} />])} />
    <Pager href={href} page={page} full={trades.length === PAGE_SIZE} />
  </Section>;
}

/** Every router trade on the network, filterable by market, wallet, side, size and age. */
export default async function ConsoleTrades({ searchParams }: Props) {
  const { config } = await requireAdminSession('/trades', searchParams);
  const search = await searchParams;
  const network = consoleNetwork(search, buildNetwork());
  const base = `/${config.slug}`;
  if (onExchange(network)) return <ExchangeView base={base} network={network} view="/trades" ask={askOf(search)} />;
  const page = pageParam(search);
  const market = addressParam(search.market);
  const trader = addressParam(search.trader);
  const side = search.side === 'YES' || search.side === 'NO' ? search.side : null;
  const minUsdcRaw = usdcParam(search.min);
  const daysValue = Number(search.days);
  const days = (DAYS as readonly number[]).includes(daysValue) ? daysValue : null;
  const keep = new URLSearchParams({ net: network });
  if (market) keep.set('market', market);
  if (trader) keep.set('trader', trader);
  if (side) keep.set('side', side);
  if (minUsdcRaw !== null && typeof search.min === 'string') keep.set('min', search.min.trim());
  if (days) keep.set('days', String(days));
  const href = (p: number) => `${base}/trades?${keep.toString()}&page=${p}`;
  return <ConsoleShell base={base} network={network} view="/trades">
    <h1 className="text-2xl font-semibold">Trades</h1>
    <form method="get" action={`${base}/trades`} className="grid gap-2 sm:grid-cols-3">
      <input type="hidden" name="net" value={network} />
      <input name="market" defaultValue={market ?? ''} placeholder="Market address" aria-label="Market address" className={field} />
      <input name="trader" defaultValue={trader ?? ''} placeholder="Wallet address" aria-label="Wallet address" className={field} />
      <select name="side" defaultValue={side ?? ''} aria-label="Side" className={field}>
        <option value="">Both sides</option><option value="YES">YES</option><option value="NO">NO</option>
      </select>
      <input name="min" defaultValue={minUsdcRaw !== null && typeof search.min === 'string' ? search.min : ''} placeholder="At least (USDC)" aria-label="Smallest trade in USDC" className={field} />
      <select name="days" defaultValue={days ? String(days) : ''} aria-label="Age" className={field}>
        <option value="">Any time</option>{DAYS.map((d) => <option key={d} value={d}>Last {d === 1 ? '24 hours' : `${d} days`}</option>)}
      </select>
      <button className={buttonClasses('secondary', 'md')}>Filter</button>
    </form>
    {networkDatabaseReady(network) ? <Suspense key={href(page)} fallback={<Loading what="Reading the trades" />}>
      <Trades base={base} network={network} filter={{ market, trader, side, minUsdcRaw, days }} page={page} href={href} />
    </Suspense> : <NotConfigured network={network} />}
  </ConsoleShell>;
}
