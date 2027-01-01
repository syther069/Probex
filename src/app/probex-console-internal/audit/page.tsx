import { Suspense } from 'react';
import { requireAdminSession } from '@/lib/admin/guard';
import { consoleNetwork, listAudit, networkDatabaseReady, pageParam, PAGE_SIZE } from '@/lib/admin/views';
import { buildNetwork } from '@/lib/network-selection';
import type { NetworkId } from '@/lib/networks';
import { readOrNull } from '../ActionList';
import { ConsoleShell, ExplorerLink, Loading, NotConfigured, Pager, Section, Table, Unread, when } from '../ConsoleShell';
import { askOf } from '../exchange/ask';
import ExchangeView, { onExchange } from '../exchange/ExchangeView';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

async function Entries({ base, network, page }: { base: string; network: NetworkId; page: number }) {
  const rows = await readOrNull('audit log', () => listAudit(network, page));
  if (!rows) return <Unread what="The log" />;
  return <Section title="Entries">
    <Table head={['Time (UTC)', 'Who', 'What', 'Details', 'Payload hash', 'Transaction']} empty="No entries yet. Every confirmed action is written here." rows={rows.map((r) => [
      when(r.at), <span key="w" className="block min-w-24 break-all font-mono text-xs">{r.actor}</span>, r.action,
      <details key="d"><summary className="cursor-pointer">Show</summary><code className="break-all text-xs">{r.payload}</code></details>,
      <code key="h" className="text-xs" title={r.payloadHash}>{r.payloadHash.slice(0, 12)}</code>,
      r.txHash ? <ExplorerLink key="t" network={network} kind="tx" value={r.txHash} /> : '',
    ])} />
    <Pager href={(p) => `${base}/audit?net=${network}${p > 1 ? `&page=${p}` : ''}`} page={page} full={rows.length === PAGE_SIZE} />
  </Section>;
}

/** Who did what on this network: the append-only log (migration 018). */
export default async function ConsoleAudit({ searchParams }: Props) {
  const { config } = await requireAdminSession('/audit', searchParams);
  const search = await searchParams;
  const network = consoleNetwork(search, buildNetwork());
  const base = `/${config.slug}`;
  if (onExchange(network)) return <ExchangeView base={base} network={network} view="/audit" ask={askOf(search)} />;
  const page = pageParam(search);
  return <ConsoleShell base={base} network={network} view="/audit">
    <h1 className="text-2xl font-semibold">Audit log</h1>
    {networkDatabaseReady(network)
      ? <Suspense key={page} fallback={<Loading what="Reading the log" />}><Entries base={base} network={network} page={page} /></Suspense>
      : <NotConfigured network={network} />}
  </ConsoleShell>;
}
