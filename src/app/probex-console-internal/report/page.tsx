import { queueMismatch } from '@/lib/admin/action-gate';
import { requireAdminSession } from '@/lib/admin/guard';
import { consoleNetwork, networkDatabaseReady } from '@/lib/admin/views';
import { activeArcNetwork } from '@/lib/arc-network';
import { arcChain } from '@/lib/contracts';
import { buildNetwork } from '@/lib/network-selection';
import { buildIntentReport } from '@/lib/x-intents-report';
import { loadReportInput } from '@/lib/x-intents-report-store';
import { readOrNull } from '../ActionList';
import { ConsoleShell, NotConfigured, Notice } from '../ConsoleShell';
import ReportBody from './ReportBody';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const WINDOWS = [7, 30, 90];

/** X Intents performance. Read-only. */
export default async function ConsoleReport({ searchParams }: Props) {
  const { config } = await requireAdminSession();
  const search = await searchParams;
  const network = consoleNetwork(search, buildNetwork());
  const base = `/${config.slug}`;
  const shell = { base, network, view: '/report' };
  const title = <h1 className="text-2xl font-semibold">X Intents report</h1>;
  if (!networkDatabaseReady(network)) return <ConsoleShell {...shell}>{title}<NotConfigured network={network} /></ConsoleShell>;
  const mismatch = queueMismatch(network);
  if (mismatch) return <ConsoleShell {...shell}>{title}<Notice>{mismatch}</Notice></ConsoleShell>;
  const days = WINDOWS.includes(Number(search.days)) ? Number(search.days) : 30;
  const report = await readOrNull('X Intents report', async () => buildIntentReport(await loadReportInput(arcChain.id, activeArcNetwork.testnet, days)));
  return <ConsoleShell {...shell}>
    {title}
    <nav aria-label="Window" className="flex gap-3 text-sm">
      {WINDOWS.map((d) => <a key={d} href={`${base}/report?net=${network}&days=${d}`} aria-current={d === days ? 'page' : undefined}
        className={d === days ? 'font-bold underline' : 'text-ink-2'}>Last {d} days</a>)}
    </nav>
    {report ? <ReportBody report={report} /> : <p role="status" className="text-sm text-ink-2">The report is unavailable right now.</p>}
  </ConsoleShell>;
}
