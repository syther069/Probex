import { requireAdminSession } from '@/lib/admin/guard';
import { consoleNetwork, listAudit, networkDatabaseReady, pageParam, PAGE_SIZE } from '@/lib/admin/views';
import { buildNetwork } from '@/lib/network-selection';
import { readOrNull } from '../ActionList';
import { ConsoleShell, ExplorerLink, NotConfigured, Pager, Section, Table, when } from '../ConsoleShell';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Who did what on this network: the append-only log (migration 018). */
export default async function ConsoleAudit({ searchParams }: Props) {
  const { config } = await requireAdminSession();
  const search = await searchParams;
  const network = consoleNetwork(search, buildNetwork());
  const base = `/${config.slug}`;
  const page = pageParam(search);
  const ready = networkDatabaseReady(network);
  const rows = ready ? await readOrNull('audit log', () => listAudit(network, page)) : null;
  return <ConsoleShell base={base} network={network} view="/audit">
    <h1 className="text-2xl font-semibold">Audit log</h1>
    {!ready ? <NotConfigured network={network} /> : rows === null ? <p role="status" className="text-sm text-ink-2">The log could not be read. Is migration 018 applied to this network?</p>
      : <Section title="Entries">
        <Table head={['Time (UTC)', 'Who', 'What', 'Details', 'Payload hash', 'Transaction']} empty="No entries." rows={rows.map((r) => [
          when(r.at), <span key="w" className="break-all font-mono text-xs">{r.actor}</span>, r.action,
          <details key="d"><summary className="cursor-pointer">Show</summary><code className="break-all text-xs">{r.payload}</code></details>,
          <code key="h" className="text-xs" title={r.payloadHash}>{r.payloadHash.slice(0, 12)}</code>,
          r.txHash ? <ExplorerLink key="t" network={network} kind="tx" value={r.txHash} /> : '',
        ])} />
        <Pager href={(p) => `${base}/audit?net=${network}${p > 1 ? `&page=${p}` : ''}`} page={page} full={rows.length === PAGE_SIZE} />
      </Section>}
  </ConsoleShell>;
}
