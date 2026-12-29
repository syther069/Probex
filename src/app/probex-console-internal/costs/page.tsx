import { Suspense } from 'react';
import { queueMismatch } from '@/lib/admin/action-gate';
import { requireAdminSession } from '@/lib/admin/guard';
import { consoleNetwork, networkDatabaseReady } from '@/lib/admin/views';
import { buildCostReport } from '@/lib/ai-cost-report';
import { usageReport } from '@/lib/ai-usage-store';
import { buildNetwork } from '@/lib/network-selection';
import type { NetworkId } from '@/lib/networks';
import { readOrNull } from '../ActionList';
import { ConsoleShell, Loading, NotConfigured, Section, Table, Unread, when } from '../ConsoleShell';
import ExchangeView, { onExchange } from '../exchange/ExchangeView';
import CostReport from './CostReport';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const dollars = (n: number) => `$${n.toFixed(2)}`;

async function Costs({ network }: { network: NetworkId }) {
  // Budgets, balance and prices are this deployment's settings, so the full report is for its own network only.
  if (queueMismatch(network) === null) {
    const full = await readOrNull('costs', buildCostReport);
    return full ? <CostReport report={full} /> : <Unread what="The costs" />;
  }
  const report = await readOrNull('costs', () => usageReport(25, network));
  if (!report) return <Unread what="The costs" />;
  return <>
    <Section title="This month by feature">
      <Table head={['Feature', 'Today', 'This month', 'Calls this month', 'Unknown cost', 'Held']} empty="No AI calls recorded this month."
        rows={report.features.map((f) => [f.feature, dollars(f.day.billedUsd + f.day.estimatedUsd), dollars(f.month.billedUsd + f.month.estimatedUsd),
          f.month.attempts, f.month.unknownAttempts, dollars(f.heldUsd)])} />
      <p className="text-xs text-ink-2">Billed and estimated costs together. Held is money reserved for runs still open or never reconciled.</p>
    </Section>
    <Section title="Latest calls">
      <Table head={['Time (UTC)', 'Feature', 'Result', 'Cost', 'Source', 'Model']} empty="No calls yet."
        rows={report.recent.map((r) => [when(r.at), r.feature, r.outcome ?? '', dollars(r.costUsd), r.costSource, r.model ?? ''])} />
    </Section>
  </>;
}

/** AI provider spend recorded in this network's database (migration 017), this UTC month per feature. */
export default async function ConsoleCosts({ searchParams }: Props) {
  const { config } = await requireAdminSession('/costs', searchParams);
  const network = consoleNetwork(await searchParams, buildNetwork());
  const base = `/${config.slug}`;
  if (onExchange(network)) return <ExchangeView base={base} network={network} view="/costs" />;
  return <ConsoleShell base={base} network={network} view="/costs">
    <h1 className="text-2xl font-semibold">Costs</h1>
    {networkDatabaseReady(network) ? <Suspense fallback={<Loading what="Reading the costs" />}><Costs network={network} /></Suspense> : <NotConfigured network={network} />}
  </ConsoleShell>;
}
