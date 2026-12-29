import { Suspense } from 'react';
import { requireAdminSession } from '@/lib/admin/guard';
import { consoleNetwork, listMarkets, marketStateParam, networkDatabaseReady, pageParam, PAGE_SIZE, type MarketState } from '@/lib/admin/views';
import { buildNetwork } from '@/lib/network-selection';
import type { NetworkId } from '@/lib/networks';
import { readOrNull } from '../ActionList';
import { ConsoleShell, ExplorerLink, Loading, NotConfigured, Pager, Section, Table, unixTime, Unread, usdc } from '../ConsoleShell';
import ExchangeView, { onExchange } from '../exchange/ExchangeView';
import NavLink from '../NavLink';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const STATES = ['OPEN', 'CLOSED', 'RESOLVED', 'VOIDED'] as const;

async function Markets({ network, state, page, link }: { network: NetworkId; state: MarketState | null; page: number; link: (state: string | null, page?: number) => string }) {
  const markets = await readOrNull('markets', () => listMarkets(network, { state, page }));
  if (!markets) return <Unread what="The markets" />;
  return <Section title={state ? `${state} markets` : 'All markets'}>
    <Table head={['Market', 'State', 'Oracle', 'Outcome', 'Closes (UTC)', 'Void after (UTC)', 'Liability', 'Trades', 'Traders', 'Volume']}
      empty={state ? `No ${state.toLowerCase()} markets.` : 'No markets indexed on this network yet.'}
      rows={markets.map((m) => [
        <span key="q" className="block min-w-56">{m.question ?? 'Question not indexed'} <ExplorerLink network={network} kind="address" value={m.marketAddress} /></span>,
        m.state, m.oracleState, m.outcome ?? '', unixTime(m.closeTime), unixTime(m.voidAfter), usdc(m.liabilityRaw), m.trades, m.traders, usdc(m.volumeRaw),
      ])} />
    <Pager href={(p) => link(state, p)} page={page} full={markets.length === PAGE_SIZE} />
  </Section>;
}

/** Indexed markets with their state, liability and trading so far. */
export default async function ConsoleMarkets({ searchParams }: Props) {
  const { config } = await requireAdminSession('/markets', searchParams);
  const search = await searchParams;
  const network = consoleNetwork(search, buildNetwork());
  const base = `/${config.slug}`;
  if (onExchange(network)) return <ExchangeView base={base} network={network} view="/markets" />;
  const page = pageParam(search);
  const state = marketStateParam(search.state);
  const link = (s: string | null, p = 1) => `${base}/markets?net=${network}${s ? `&state=${s}` : ''}${p > 1 ? `&page=${p}` : ''}`;
  return <ConsoleShell base={base} network={network} view="/markets">
    <h1 className="text-2xl font-semibold">Markets</h1>
    <nav aria-label="Market state" className="flex flex-wrap gap-2">
      {[null, ...STATES].map((s) => <NavLink key={s ?? 'all'} href={link(s)} current={s === state}>{s ?? 'All'}</NavLink>)}
    </nav>
    {networkDatabaseReady(network)
      ? <Suspense key={`${state} ${page}`} fallback={<Loading what="Reading the markets" />}><Markets network={network} state={state} page={page} link={link} /></Suspense>
      : <NotConfigured network={network} />}
  </ConsoleShell>;
}
