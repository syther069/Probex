import { Suspense } from 'react';
import { queueMismatch } from '@/lib/admin/action-gate';
import { requireAdminSession } from '@/lib/admin/guard';
import { consoleNetwork, networkDatabaseReady } from '@/lib/admin/views';
import { activeArcNetwork } from '@/lib/arc-network';
import { arcChain } from '@/lib/contracts';
import { buildNetwork } from '@/lib/network-selection';
import { buildIntentReport } from '@/lib/x-intents-report';
import { loadReportInput } from '@/lib/x-intents-report-store';
import { readOrNull } from '../ActionList';
import { ConsoleShell, Loading, NotConfigured, Notice } from '../ConsoleShell';
import ExchangeView, { onExchange } from '../exchange/ExchangeView';
import NavLink from '../NavLink';
import ReportBody from './ReportBody';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const WINDOWS = [7, 30, 90];

async function Report({ days }: { days: number }) {
  const report = await readOrNull('X Intents report', async () => buildIntentReport(await loadReportInput(arcChain.id, activeArcNetwork.testnet, days)));
  return report ? <ReportBody report={report} /> : <p role="status" className="text-sm text-ink-2">The report is unavailable right now.</p>;
}

/** X Intents performance. Read-only. */
export default async function ConsoleReport({ searchParams }: Props) {
  const { config } = await requireAdminSession('/report', searchParams);
  const search = await searchParams;
  const network = consoleNetwork(search, buildNetwork());
  const base = `/${config.slug}`;
  if (onExchange(network)) return <ExchangeView base={base} network={network} view="/report" />;
  const shell = { base, network, view: '/report' };
  const title = <h1 className="text-2xl font-semibold">X Intents report</h1>;
  if (!networkDatabaseReady(network)) return <ConsoleShell {...shell}>{title}<NotConfigured network={network} /></ConsoleShell>;
  const mismatch = queueMismatch(network);
  if (mismatch) return <ConsoleShell {...shell}>{title}<Notice>{mismatch}</Notice></ConsoleShell>;
  const days = WINDOWS.includes(Number(search.days)) ? Number(search.days) : 30;
  return <ConsoleShell {...shell}>
    {title}
    <nav aria-label="Window" className="flex flex-wrap gap-2">
      {WINDOWS.map((d) => <NavLink key={d} href={`${base}/report?net=${network}&days=${d}`} current={d === days}>Last {d} days</NavLink>)}
    </nav>
    <Suspense key={days} fallback={<Loading what="Building the report" />}><Report days={days} /></Suspense>
  </ConsoleShell>;
}
