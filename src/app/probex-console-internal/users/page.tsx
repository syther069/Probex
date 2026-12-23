import { requireAdminSession } from '@/lib/admin/guard';
import { addressSearch, consoleNetwork, listUsers, networkDatabaseReady, pageParam, PAGE_SIZE } from '@/lib/admin/views';
import { buildNetwork } from '@/lib/network-selection';
import { AddressLink, ConsoleShell, NotConfigured, Pager, Section, Table, usdc, when } from '../ConsoleShell';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Wallets seen on this network, searchable by address. Shared accounts and usernames arrive with PR 5. */
export default async function ConsoleUsers({ searchParams }: Props) {
  const { config } = await requireAdminSession();
  const search = await searchParams;
  const network = consoleNetwork(search, buildNetwork());
  const base = `/${config.slug}`;
  const page = pageParam(search);
  const raw = typeof search.q === 'string' ? search.q.trim() : '';
  const query = addressSearch(raw);
  const users = networkDatabaseReady(network) && (raw === '' || query) ? await listUsers(network, query, page) : null;
  const href = (p: number) => `${base}/users?net=${network}&page=${p}${query ? `&q=${query}` : ''}`;
  return <ConsoleShell base={base} network={network} view="/users">
    <h1 className="text-2xl font-semibold">Users</h1>
    <form method="get" action={`${base}/users`} className="flex gap-2">
      <input type="hidden" name="net" value={network} />
      <input name="q" defaultValue={raw} placeholder="Address or its start (0x…)" aria-label="Search by address"
        className="w-full rounded-xl border border-rule bg-sunken px-3 py-2 text-sm" />
      <button className="rounded-xl border border-ink-3 px-4 py-2 text-sm font-bold">Search</button>
    </form>
    {raw !== '' && !query ? <p role="status" className="text-sm text-ink-2">Search takes an address or its start, in hex.</p> : null}
    {!networkDatabaseReady(network) ? <NotConfigured network={network} /> : users ? <Section title="Wallets">
      <Table head={['Address', 'Trades', 'Volume', 'First trade (UTC)', 'Last trade (UTC)']} empty="No wallets found."
        rows={users.map((u) => [<AddressLink key="a" base={base} network={network} address={u.address} />, u.trades, usdc(u.volumeRaw), when(u.firstSeenAt), when(u.lastSeenAt)])} />
      <Pager href={href} page={page} full={users.length === PAGE_SIZE} />
      <p className="text-xs text-ink-2">A wallet with no trades holds outcome tokens it received by transfer.</p>
    </Section> : null}
  </ConsoleShell>;
}
