import { Suspense } from 'react';
import { actionsRefusal, queueMismatch } from '@/lib/admin/action-gate';
import { requireAdminSession } from '@/lib/admin/guard';
import { consoleNetwork, networkDatabaseReady } from '@/lib/admin/views';
import { buildNetwork } from '@/lib/network-selection';
import { LatestActions } from '../ActionList';
import { ConsoleShell, Loading, NotConfigured, Notice } from '../ConsoleShell';
import ExchangeView, { onExchange } from '../exchange/ExchangeView';
import SiteData from '../SiteData';
import Queue from './Queue';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Every unfinished market, what its sources say and its next step. Nothing here happens by itself. Each action checks the chain again. */
export default async function ConsoleSettlement({ searchParams }: Props) {
  const { config } = await requireAdminSession('/settlement', searchParams);
  const network = consoleNetwork(await searchParams, buildNetwork());
  const base = `/${config.slug}`;
  if (onExchange(network)) return <ExchangeView base={base} network={network} view="/settlement" />;
  const shell = { base, network, view: '/settlement' };
  const title = <h1 className="text-2xl font-semibold">Settlement queue</h1>;
  if (!networkDatabaseReady(network)) return <ConsoleShell {...shell}>{title}<NotConfigured network={network} /></ConsoleShell>;
  const mismatch = queueMismatch(network);
  if (mismatch) return <ConsoleShell {...shell}>{title}<Notice>{mismatch}</Notice></ConsoleShell>;
  const off = actionsRefusal(network) ?? (process.env.ENABLE_X_INTENTS_SETTLE === 'true' ? null : 'Settlement actions are off: ENABLE_X_INTENTS_SETTLE is not true. The results below are still read.');
  return <ConsoleShell {...shell}>
    {title}
    {off ? <Notice>{off}</Notice> : null}
    <Suspense fallback={<Loading what="Reading the markets" />}><Queue base={base} network={network} off={off !== null} /></Suspense>
    <SiteData base={base} network={network} />
    <Suspense fallback={<Loading what="Reading the latest actions" />}><LatestActions base={base} network={network} /></Suspense>
  </ConsoleShell>;
}
