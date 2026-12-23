import { requireAdminSession } from '@/lib/admin/guard';
import { consoleNetwork, getOverview, networkDatabaseReady } from '@/lib/admin/views';
import { buildNetwork } from '@/lib/network-selection';
import { SessionControls } from './ConsoleForms';
import { ConsoleShell, NotConfigured, Section, Table, usdc, when } from './ConsoleShell';

const KIND_LABEL: Record<string, string> = {
  register_ok: 'Passkey registered',
  register_failed: 'Registration failed',
  login_ok: 'Signed in',
  login_failed: 'Sign-in failed',
  setup_code_failed: 'Wrong setup code',
  action_confirmed: 'Action confirmed',
  action_failed: 'Action check failed',
  logout: 'Signed out',
  logout_all: 'Signed out everywhere',
};

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Console home: the network overview and sign-in activity. Without a valid session this is the site's normal 404. */
export default async function ConsoleHome({ searchParams }: Props) {
  const { session, config, store } = await requireAdminSession();
  const network = consoleNetwork(await searchParams, buildNetwork());
  const base = `/${config.slug}`;
  const [passkeys, events, overview] = await Promise.all([
    store.listPasskeys(),
    store.recentEvents(20),
    networkDatabaseReady(network) ? getOverview(network) : Promise.resolve(null),
  ]);
  return <ConsoleShell base={base} network={network} view="">
    <h1 className="text-3xl font-semibold">Probex console</h1>
    <p className="text-sm text-ink-2">
      Signed in with {passkeys.find((p) => p.id === session.passkeyId)?.label ?? 'a passkey'} until{' '}
      {session.expiresAt.toISOString().slice(11, 16)} UTC at the latest, or 30 minutes without use.
    </p>
    {overview ? <>
      <Section title="Overview">
        <Table head={['', 'Total', 'Last 7 days', 'Last 24 hours']} empty="" rows={[
          ['Trades', overview.trades.total, overview.trades.week, overview.trades.day],
          ['Active traders', overview.traders.total, overview.traders.week, overview.traders.day],
          ['Volume', usdc(overview.volumeRaw.total), usdc(overview.volumeRaw.week), usdc(overview.volumeRaw.day)],
        ]} />
        <p className="text-sm text-ink-2">
          Open interest {usdc(overview.openInterestRaw)}. Index last advanced {when(overview.lastIndexedAt) || 'never'} UTC.
          {overview.insolventMarkets > 0 ? ` ${overview.insolventMarkets} market(s) failed the last solvency check.` : ' No market failed the last solvency check.'}
        </p>
        <p className="text-xs text-ink-2">
          Trades are router buys and sales by the time they were indexed. Accounts, fees earned, operator balances and
          watchtower health are not shown yet.
        </p>
      </Section>
      <Section title="Markets by state">
        <Table head={['Protocol (V2 includes V2.1)', 'State', 'Markets']} empty="No markets indexed on this network yet."
          rows={overview.markets.map((m) => [`V${m.version}`, m.state, m.count])} />
      </Section>
    </> : <NotConfigured network={network} />}
    <Section title="Passkeys">
      <ul className="text-sm text-ink-2">
        {passkeys.map((p) => <li key={p.id}>{p.label}</li>)}
      </ul>
    </Section>
    <Section title="Recent sign-in activity">
      <Table head={['Time (UTC)', 'Event', 'Detail']} empty="No sign-in activity yet."
        rows={events.map((e) => [when(e.at.toISOString()), KIND_LABEL[e.kind] ?? e.kind, e.detail ?? ''])} />
    </Section>
    <SessionControls base={base} />
  </ConsoleShell>;
}
