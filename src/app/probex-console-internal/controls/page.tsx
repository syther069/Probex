import { actionsRefusal, queueMismatch } from '@/lib/admin/action-gate';
import { readPauseState } from '@/lib/admin/chain-actions';
import { requireAdminSession } from '@/lib/admin/guard';
import { consoleNetwork, listMarkets, networkDatabaseReady, pageParam, PAGE_SIZE } from '@/lib/admin/views';
import { buildNetwork } from '@/lib/network-selection';
import { ActionButton } from '../ActionConfirm';
import { ActionList, loadActions, readOrNull } from '../ActionList';
import { ConsoleShell, ExplorerLink, NotConfigured, Notice, Pager, Section, Table } from '../ConsoleShell';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const word = (paused: boolean | null | undefined) => (paused === true ? 'Paused' : paused === false ? 'Trading' : 'Unknown');

/** Pause or resume trading on every market or one market, through the pause guardian key. */
export default async function ConsoleControls({ searchParams }: Props) {
  const { config } = await requireAdminSession();
  const search = await searchParams;
  const network = consoleNetwork(search, buildNetwork());
  const base = `/${config.slug}`;
  const shell = { base, network, view: '/controls' };
  const title = <h1 className="text-2xl font-semibold">Controls</h1>;
  if (!networkDatabaseReady(network)) return <ConsoleShell {...shell}>{title}<NotConfigured network={network} /></ConsoleShell>;
  const mismatch = queueMismatch(network);
  if (mismatch) return <ConsoleShell {...shell}>{title}<Notice>{mismatch}</Notice></ConsoleShell>;
  const page = pageParam(search);
  const [actions, listed] = await Promise.all([loadActions(network), readOrNull('open markets', () => listMarkets(network, { state: 'OPEN', page }))]);
  // The V2.1 factory is the only one these controls reach; V2 markets are still listed on the Markets page.
  const markets = (listed ?? []).filter((m) => m.isV2_1);
  const pause = await readOrNull('pause state', () => readPauseState(network, markets.map((m) => m.marketAddress)));
  const refusal = actionsRefusal(network);
  const toggle = (paused: boolean | null | undefined, marketId?: string) => {
    const shown = { base, network, kind: 'pause' };
    const target = marketId ? { marketId } : {};
    // When the state cannot be read, both buttons are offered: stopping trading must not depend on this page's read.
    return <span className="flex flex-wrap gap-2">
      {paused !== true ? <ActionButton {...shown} input={{ ...target, paused: true }} label={marketId ? 'Pause' : 'Pause all trading'} tone="danger" /> : null}
      {paused !== false ? <ActionButton {...shown} input={{ ...target, paused: false }} label={marketId ? 'Resume' : 'Resume all trading'} /> : null}
    </span>;
  };
  return <ConsoleShell {...shell}>
    {title}
    {refusal ? <Notice>{refusal}</Notice> : null}
    <Section title="All markets">
      <p className="text-sm">Now: <strong>{word(pause?.global)}</strong></p>
      <p className="text-xs text-ink-2">A pause stops buying, selling, adding liquidity and creating markets. Removing liquidity, redeeming pairs and claims keep working.</p>
      {toggle(pause?.global)}
    </Section>
    <Section title="One market">
      {listed === null ? <p className="text-sm text-ink-2">The market index could not be read.</p> : <>
        <Table head={['Market', 'Now', '']} empty="No open markets on this page." rows={markets.map((m) => {
          const paused = pause?.markets.get(m.marketAddress);
          return [
            <span key="q">{m.question ?? 'Question not indexed'} <ExplorerLink network={network} kind="address" value={m.marketAddress} /></span>,
            word(paused), <span key="a">{toggle(paused, m.marketId)}</span>,
          ];
        })} />
        <Pager href={(p) => `${base}/controls?net=${network}${p > 1 ? `&page=${p}` : ''}`} page={page} full={listed.length === PAGE_SIZE} />
      </>}
    </Section>
    <ActionList base={base} network={network} actions={actions} />
  </ConsoleShell>;
}
