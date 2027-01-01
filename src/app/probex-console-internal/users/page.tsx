import { Suspense } from 'react';
import { buttonClasses } from '@/components/ui/Button';
import { requireAdminSession } from '@/lib/admin/guard';
import { addressSearch, consoleNetwork, listUsers, networkDatabaseReady, pageParam, PAGE_SIZE } from '@/lib/admin/views';
import { buildNetwork } from '@/lib/network-selection';
import type { NetworkId } from '@/lib/networks';
import { readOrNull } from '../ActionList';
import { AddressLink, ConsoleShell, Loading, NotConfigured, Pager, Section, Table, Unread, usdc, when } from '../ConsoleShell';
import { askOf } from '../exchange/ask';
import ExchangeView, { onExchange } from '../exchange/ExchangeView';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

async function Wallets({ base, network, query, page, href }: { base: string; network: NetworkId; query: string | null; page: number; href: (page: number) => string }) {
  const users = await readOrNull('wallets', () => listUsers(network, query, page));
  if (!users) return <Unread what="The wallets" />;
  return <Section title="Wallets">
    <Table head={['Address', 'Trades', 'Volume', 'First trade (UTC)', 'Last trade (UTC)']} empty="No wallets found."
      rows={users.map((u) => [<AddressLink key="a" base={base} network={network} address={u.address} />, u.trades, usdc(u.volumeRaw), when(u.firstSeenAt), when(u.lastSeenAt)])} />
    <Pager href={href} page={page} full={users.length === PAGE_SIZE} />
    <p className="text-xs text-ink-2">A wallet with no trades holds outcome tokens it received by transfer.</p>
  </Section>;
}

/** Wallets seen on this network, searchable by address. Shared accounts and usernames arrive with PR 5. */
export default async function ConsoleUsers({ searchParams }: Props) {
  const { config } = await requireAdminSession('/users', searchParams);
  const search = await searchParams;
  const network = consoleNetwork(search, buildNetwork());
  const base = `/${config.slug}`;
  if (onExchange(network)) return <ExchangeView base={base} network={network} view="/users" ask={askOf(search)} />;
  const page = pageParam(search);
  const raw = typeof search.q === 'string' ? search.q.trim() : '';
  const query = addressSearch(raw);
  const href = (p: number) => `${base}/users?net=${network}&page=${p}${query ? `&q=${query}` : ''}`;
  return <ConsoleShell base={base} network={network} view="/users">
    <h1 className="text-2xl font-semibold">Users</h1>
    <form method="get" action={`${base}/users`} className="flex gap-2">
      <input type="hidden" name="net" value={network} />
      <input name="q" defaultValue={raw} placeholder="Address or its start (0x…)" aria-label="Search by address"
        className="w-full rounded-xl border border-rule bg-sunken px-3 py-2 text-sm" />
      <button className={buttonClasses('secondary', 'md')}>Search</button>
    </form>
    {raw !== '' && !query ? <p role="status" className="text-sm text-ink-2">Search takes an address or its start, in hex.</p> : null}
    {!networkDatabaseReady(network) ? <NotConfigured network={network} /> : raw === '' || query ? <Suspense key={href(page)} fallback={<Loading what="Reading the wallets" />}>
      <Wallets base={base} network={network} query={query} page={page} href={href} />
    </Suspense> : null}
  </ConsoleShell>;
}
