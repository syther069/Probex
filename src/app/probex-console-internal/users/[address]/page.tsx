import { notFound } from 'next/navigation';
import { audit } from '@/lib/admin/audit-log';
import { requireAdminSession } from '@/lib/admin/guard';
import { addressParam, consoleNetwork, getUserDetail, networkDatabaseReady } from '@/lib/admin/views';
import { buildNetwork } from '@/lib/network-selection';
import { ConsoleShell, ExplorerLink, NotConfigured, Section, shares, Table, usdc, when } from '../../ConsoleShell';
import ExchangeView, { onExchange } from '../../exchange/ExchangeView';

type Props = {
  params: Promise<{ address: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * One wallet on one network. Every look is written to that network's audit log first (mainnet plan 6.7); if the log
 * cannot be written, the page fails instead of showing the data.
 */
export default async function ConsoleUser({ params, searchParams }: Props) {
  const address = addressParam((await params).address);
  if (!address) notFound();
  const { session, config } = await requireAdminSession(`/users/${address}`, searchParams);
  const network = consoleNetwork(await searchParams, buildNetwork());
  const base = `/${config.slug}`;
  if (onExchange(network)) {
    // The same rule on mainnet: first the note that somebody looked, then the data.
    if (networkDatabaseReady(network)) await audit(network, session.passkeyId, 'view_user', { address });
    return <ExchangeView base={base} network={network} view="/users" ask={{ wallet: address, one: true }} />;
  }
  if (!networkDatabaseReady(network)) {
    return <ConsoleShell base={base} network={network} view="/users"><NotConfigured network={network} /></ConsoleShell>;
  }
  await audit(network, session.passkeyId, 'view_user', { address });
  const user = await getUserDetail(network, address);
  return <ConsoleShell base={base} network={network} view="/users">
    <h1 className="text-2xl font-semibold break-all font-mono">{address}</h1>
    <p className="text-sm text-ink-2"><ExplorerLink network={network} kind="address" value={address} label="Open on the Arc explorer" /></p>
    <Section title="Holdings">
      <Table head={['Market', 'Side', 'Shares', 'State', 'Outcome']} empty="No outcome tokens held."
        rows={user.holdings.map((h) => [h.question ?? <ExplorerLink key="m" network={network} kind="address" value={h.marketAddress} />, h.side, shares(h.tokensRaw), h.state, h.outcome ?? ''])} />
    </Section>
    <Section title="Money in and out per market">
      <Table head={['Market', 'Trades', 'Spent', 'Received from sales']} empty="No router trades."
        rows={user.markets.map((m) => [m.question ?? <ExplorerLink key="m" network={network} kind="address" value={m.market} />, m.trades, usdc(m.spentRaw), usdc(m.proceedsRaw)])} />
    </Section>
    <Section title="Latest trades">
      <Table head={['Time (UTC)', 'Trade', 'Side', 'USDC', 'Shares', 'Market', 'Transaction']} empty="No router trades."
        rows={user.trades.map((t) => [when(t.at), t.kind, t.side ?? '', usdc(t.usdcRaw), shares(t.tokensRaw), t.question ?? <ExplorerLink key="m" network={network} kind="address" value={t.market} />,
          <ExplorerLink key="t" network={network} kind="tx" value={t.txHash} />])} />
      <p className="text-xs text-ink-2">Up to 100 trades; the Trades view filters by this wallet for more. Claims are not indexed yet.</p>
    </Section>
  </ConsoleShell>;
}
