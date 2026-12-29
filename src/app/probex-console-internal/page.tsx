import { Suspense } from 'react';
import { requireAdminSession } from '@/lib/admin/guard';
import { consoleNetwork, getOverview, networkDatabaseReady } from '@/lib/admin/views';
import { buildNetwork } from '@/lib/network-selection';
import { queueMismatch } from '@/lib/admin/action-gate';
import type { AdminStore } from '@/lib/admin/store';
import type { NetworkId } from '@/lib/networks';
import { readOrNull } from './ActionList';
import { SessionControls } from './ConsoleForms';
import { ConsoleShell, Loading, NotConfigured, Section, Table, Unread, usdc, when } from './ConsoleShell';
import ExchangeView, { onExchange } from './exchange/ExchangeView';
import NeedsYou from './NeedsYou';
import SiteData from './SiteData';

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

async function Overview({ network }: { network: NetworkId }) {
  const overview = await readOrNull('overview', () => getOverview(network));
  if (!overview) return <Unread what="The overview" />;
  return <>
    <Section title="Overview">
      <Table head={['', 'Total', 'Last 7 days', 'Last 24 hours']} empty="" rows={[
        ['Trades', overview.trades.total, overview.trades.week, overview.trades.day],
        ['Active traders', overview.traders.total, overview.traders.week, overview.traders.day],
        ['Volume', usdc(overview.volumeRaw.total), usdc(overview.volumeRaw.week), usdc(overview.volumeRaw.day)],
      ]} />
      <p className="text-sm text-ink-2">
        Open interest {usdc(overview.openInterestRaw)}.
        {overview.insolventMarkets > 0 ? ` ${overview.insolventMarkets} market(s) failed the last solvency check.` : ' No market failed the last solvency check.'}
      </p>
      <p className="text-xs text-ink-2">Trades are router buys and sales by the time they were indexed.</p>
    </Section>
    <Section title="Markets by state">
      <Table head={['Protocol (V2 includes V2.1)', 'State', 'Markets']} empty="No markets indexed on this network yet."
        rows={overview.markets.map((m) => [`V${m.version}`, m.state, m.count])} />
    </Section>
  </>;
}

async function SignIns({ store, passkeyId, until }: { store: AdminStore; passkeyId: string; until: string }) {
  const read = await readOrNull('sign-in activity', () => Promise.all([store.listPasskeys(), store.recentEvents(20)]));
  if (!read) return <Unread what="The sign-in activity" />;
  const [passkeys, events] = read;
  return <>
    <Section title="Passkeys">
      <p className="text-sm text-ink-2">Signed in with {passkeys.find((p) => p.id === passkeyId)?.label ?? 'a passkey'} until {until} UTC at the latest, or 30 minutes without use.</p>
      <ul className="text-sm text-ink-2">{passkeys.map((p) => <li key={p.id}>{p.label}</li>)}</ul>
    </Section>
    <Section title="Recent sign-in activity">
      <Table head={['Time (UTC)', 'Event', 'Detail']} empty="No sign-in activity yet."
        rows={events.map((e) => [when(e.at.toISOString()), KIND_LABEL[e.kind] ?? e.kind, e.detail ?? ''])} />
    </Section>
  </>;
}

/** Console home: what waits for the owner, how old the site data is, the network overview and sign-in activity. */
export default async function ConsoleHome({ searchParams }: Props) {
  const { session, config, store } = await requireAdminSession('', searchParams);
  const network = consoleNetwork(await searchParams, buildNetwork());
  const base = `/${config.slug}`;
  const signedIn = <>
    <Suspense fallback={<Loading what="Reading the sign-in activity" />}>
      <SignIns store={store} passkeyId={session.passkeyId} until={session.expiresAt.toISOString().slice(11, 16)} />
    </Suspense>
    <SessionControls base={base} />
  </>;
  if (onExchange(network)) return <ExchangeView base={base} network={network} view="">{signedIn}</ExchangeView>;
  const ready = networkDatabaseReady(network);
  return <ConsoleShell base={base} network={network} view="">
    <h1 className="text-3xl font-semibold">Probex console</h1>
    {ready && queueMismatch(network) === null ? <>
      <Suspense fallback={<Loading what="Reading the markets" />}><NeedsYou base={base} network={network} /></Suspense>
      <SiteData base={base} network={network} />
    </> : null}
    {ready ? <Suspense fallback={<Loading what="Reading the overview" />}><Overview network={network} /></Suspense> : <NotConfigured network={network} />}
    {signedIn}
  </ConsoleShell>;
}
