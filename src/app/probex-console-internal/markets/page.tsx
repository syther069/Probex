import { requireAdminSession } from '@/lib/admin/guard';
import { consoleNetwork, listMarkets, marketStateParam, networkDatabaseReady, pageParam, PAGE_SIZE } from '@/lib/admin/views';
import { buildNetwork } from '@/lib/network-selection';
import { ConsoleShell, ExplorerLink, NotConfigured, Pager, Section, Table, unixTime, usdc } from '../ConsoleShell';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const STATES = ['OPEN', 'CLOSED', 'RESOLVED', 'VOIDED'] as const;

/** Indexed markets with their state, liability and trading so far. */
export default async function ConsoleMarkets({ searchParams }: Props) {
  const { config } = await requireAdminSession();
  const search = await searchParams;
  const network = consoleNetwork(search, buildNetwork());
  const base = `/${config.slug}`;
  const page = pageParam(search);
  const state = marketStateParam(search.state);
  const markets = networkDatabaseReady(network) ? await listMarkets(network, { state, page }) : null;
  const link = (s: string | null, p = 1) => `${base}/markets?net=${network}${s ? `&state=${s}` : ''}${p > 1 ? `&page=${p}` : ''}`;
  return <ConsoleShell base={base} network={network} view="/markets">
    <h1 className="text-2xl font-semibold">Markets</h1>
    <nav aria-label="Market state" className="flex flex-wrap gap-3 text-sm">
      {[null, ...STATES].map((s) => <a key={s ?? 'all'} href={link(s)} className={s === state ? 'font-bold underline' : 'text-ink-2'}>{s ?? 'All'}</a>)}
    </nav>
    {markets ? <Section title={state ? `${state} markets` : 'All markets'}>
      <Table head={['Market', 'State', 'Oracle', 'Outcome', 'Closes (UTC)', 'Void after (UTC)', 'Liability', 'Trades', 'Traders', 'Volume']}
        empty="No markets."
        rows={markets.map((m) => [
          <span key="q">{m.question ?? 'Question not indexed'} <ExplorerLink network={network} kind="address" value={m.marketAddress} /></span>,
          m.state, m.oracleState, m.outcome ?? '', unixTime(m.closeTime), unixTime(m.voidAfter), usdc(m.liabilityRaw), m.trades, m.traders, usdc(m.volumeRaw),
        ])} />
      <Pager href={(p) => link(state, p)} page={page} full={markets.length === PAGE_SIZE} />
    </Section> : <NotConfigured network={network} />}
  </ConsoleShell>;
}
