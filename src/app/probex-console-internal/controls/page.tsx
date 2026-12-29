import { Suspense } from 'react';
import { actionsRefusal, queueMismatch } from '@/lib/admin/action-gate';
import { readPauseState } from '@/lib/admin/chain-actions';
import { requireAdminSession } from '@/lib/admin/guard';
import { consoleNetwork, listMarkets, networkDatabaseReady, pageParam, PAGE_SIZE } from '@/lib/admin/views';
import { buildNetwork } from '@/lib/network-selection';
import { ActionButton } from '../ActionConfirm';
import type { NetworkId } from '@/lib/networks';
import { LatestActions, readOrNull } from '../ActionList';
import { ConsoleShell, ExplorerLink, Loading, NotConfigured, Notice, Pager, Section, Table, Unread } from '../ConsoleShell';
import ExchangeView, { onExchange } from '../exchange/ExchangeView';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const word = (paused: boolean | null | undefined) => (paused === true ? 'Paused' : paused === false ? 'Trading' : 'Unknown');

type Shown = { base: string; network: NetworkId };

/** When a state cannot be read, both buttons are offered: stopping trading must not depend on this page's read. */
function Toggle({ base, network, paused, marketId }: Shown & { paused: boolean | null | undefined; marketId: string }) {
  const shown = { base, network, kind: 'pause' };
  return <span className="flex flex-wrap gap-2">
    {paused !== true ? <ActionButton {...shown} input={{ marketId, paused: true }} label="Pause" tone="danger" /> : null}
    {paused !== false ? <ActionButton {...shown} input={{ marketId, paused: false }} label="Resume" /> : null}
  </span>;
}

async function EveryMarket({ base, network }: Shown) {
  const state = await readOrNull('pause state', () => readPauseState(network, []));
  return <div className="flex flex-wrap items-center gap-3">
    <p className="text-sm">Now: <strong>{word(state?.global)}</strong></p>
    {state?.global !== false ? <ActionButton base={base} network={network} kind="pause" input={{ paused: false }} label="Resume all trading" /> : null}
  </div>;
}

async function OneMarket({ base, network, page }: Shown & { page: number }) {
  const listed = await readOrNull('open markets', () => listMarkets(network, { state: 'OPEN', page }));
  if (!listed) return <Unread what="The markets" />;
  // The V2.1 factory is the only one these controls reach; V2 markets are still listed on the Markets page.
  const markets = listed.filter((m) => m.isV2_1);
  const pause = markets.length ? await readOrNull('pause state', () => readPauseState(network, markets.map((m) => m.marketAddress))) : null;
  return <Section title="One market">
    <Table head={['Market', 'Now', '']} empty="No open markets on this page." rows={markets.map((m) => {
      const paused = pause?.markets.get(m.marketAddress);
      return [
        <span key="q" className="block min-w-48">{m.question ?? 'Question not indexed'} <ExplorerLink network={network} kind="address" value={m.marketAddress} /></span>,
        word(paused), <Toggle key="a" base={base} network={network} paused={paused} marketId={m.marketId} />,
      ];
    })} />
    <Pager href={(p) => `${base}/controls?net=${network}${p > 1 ? `&page=${p}` : ''}`} page={page} full={listed.length === PAGE_SIZE} />
  </Section>;
}

/** Pause or resume trading on every market or one market, through the pause guardian key. */
export default async function ConsoleControls({ searchParams }: Props) {
  const { config } = await requireAdminSession('/controls', searchParams);
  const search = await searchParams;
  const network = consoleNetwork(search, buildNetwork());
  const base = `/${config.slug}`;
  if (onExchange(network)) return <ExchangeView base={base} network={network} view="/controls" />;
  const shown = { base, network };
  const shell = { ...shown, view: '/controls' };
  const title = <h1 className="text-2xl font-semibold">Controls</h1>;
  if (!networkDatabaseReady(network)) return <ConsoleShell {...shell}>{title}<NotConfigured network={network} /></ConsoleShell>;
  const mismatch = queueMismatch(network);
  if (mismatch) return <ConsoleShell {...shell}>{title}<Notice>{mismatch}</Notice></ConsoleShell>;
  const page = pageParam(search);
  const refusal = actionsRefusal(network);
  return <ConsoleShell {...shell}>
    {title}
    {refusal ? <Notice>{refusal}</Notice> : null}
    <Section title="All markets">
      <p className="text-xs text-ink-2">A pause stops buying, selling, adding liquidity and creating markets. Removing liquidity, redeeming pairs and claims keep working.</p>
      <Suspense fallback={<p role="status" className="text-sm text-ink-2">Reading the pause state</p>}><EveryMarket {...shown} /></Suspense>
      <ActionButton {...shown} kind="pause" input={{ paused: true }} label="Pause all trading" tone="danger" />
    </Section>
    <Suspense key={page} fallback={<Loading what="Reading the markets" />}><OneMarket {...shown} page={page} /></Suspense>
    <Suspense fallback={<Loading what="Reading the latest actions" />}><LatestActions {...shown} /></Suspense>
  </ConsoleShell>;
}
