import { queueMismatch } from '@/lib/admin/action-gate';
import { requireAdminSession } from '@/lib/admin/guard';
import { consoleNetwork, networkDatabaseReady } from '@/lib/admin/views';
import { buildCostReport } from '@/lib/ai-cost-report';
import { usageReport } from '@/lib/ai-usage-store';
import { buildNetwork } from '@/lib/network-selection';
import { ConsoleShell, NotConfigured, Section, Table, when } from '../ConsoleShell';
import CostReport from './CostReport';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const dollars = (n: number) => `$${n.toFixed(2)}`;

/** AI provider spend recorded in this network's database (migration 017), this UTC month per feature. */
export default async function ConsoleCosts({ searchParams }: Props) {
  const { config } = await requireAdminSession();
  const network = consoleNetwork(await searchParams, buildNetwork());
  const base = `/${config.slug}`;
  const ready = networkDatabaseReady(network);
  // Budgets, balance and prices are this deployment's settings, so the full report is for its own network only.
  const full = ready && queueMismatch(network) === null ? await buildCostReport() : null;
  const report = ready && !full ? await usageReport(25, network) : null;
  return <ConsoleShell base={base} network={network} view="/costs">
    <h1 className="text-2xl font-semibold">Costs</h1>
    {full ? <CostReport report={full} /> : report ? <>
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
    </> : <NotConfigured network={network} />}
  </ConsoleShell>;
}
