import { actionsRefusal, queueMismatch } from '@/lib/admin/action-gate';
import { requireAdminSession } from '@/lib/admin/guard';
import {
  closeToVoid, listSettlementQueue, settlementStage, settlesByHand, STAGE_ORDER, STAGE_TITLE, type SettlementRow, type SettlementStage,
} from '@/lib/admin/settlement-queue';
import { consoleNetwork, networkDatabaseReady } from '@/lib/admin/views';
import { buildNetwork } from '@/lib/network-selection';
import type { NetworkId } from '@/lib/networks';
import { ActionButton } from '../ActionConfirm';
import { ActionList, loadActions, readOrNull } from '../ActionList';
import { ConsoleShell, ExplorerLink, NotConfigured, Notice, Section, unixTime } from '../ConsoleShell';
import ProposeForm from './ProposeForm';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

function MarketActions({ base, network, market: m, stage }: { base: string; network: NetworkId; market: SettlementRow; stage: SettlementStage }) {
  const action = { base, network };
  if (stage === 'void') return <ActionButton {...action} kind="market.void" input={{ marketId: m.marketId }} label="Void and refund" tone="danger" />;
  if (!settlesByHand(m) || !m.intentId) {
    return stage === 'request' || stage === 'awaiting' ? <p className="text-xs text-ink-2">Settled by the maintenance job, or from the runbook for a mirrored market.</p> : null;
  }
  if (stage === 'open') return <ActionButton {...action} kind="market.close" input={{ id: m.intentId }} label="Close trading now" tone="danger" />;
  if (stage === 'request') return <ActionButton {...action} kind="market.request" input={{ id: m.intentId }} label="Request resolution" tone="primary" />;
  if (stage === 'awaiting') return <ProposeForm {...action} intentId={m.intentId} />;
  return null;
}

/** Markets that need a settlement step. The list comes from the index; each action checks the chain again. */
export default async function ConsoleSettlement({ searchParams }: Props) {
  const { config } = await requireAdminSession();
  const network = consoleNetwork(await searchParams, buildNetwork());
  const base = `/${config.slug}`;
  const shell = { base, network, view: '/settlement' };
  const title = <h1 className="text-2xl font-semibold">Settlement queue</h1>;
  if (!networkDatabaseReady(network)) return <ConsoleShell {...shell}>{title}<NotConfigured network={network} /></ConsoleShell>;
  const mismatch = queueMismatch(network);
  if (mismatch) return <ConsoleShell {...shell}>{title}<Notice>{mismatch}</Notice></ConsoleShell>;
  const now = Math.floor(Date.now() / 1000);
  const [actions, markets] = await Promise.all([loadActions(network), readOrNull('settlement queue', () => listSettlementQueue(network, now))]);
  const off = actionsRefusal(network) ?? (process.env.ENABLE_X_INTENTS_SETTLE === 'true' ? null : 'Settlement actions are off: ENABLE_X_INTENTS_SETTLE is not true.');
  return <ConsoleShell {...shell}>
    {title}
    {off ? <Notice>{off}</Notice> : null}
    <ActionList base={base} network={network} actions={actions} />
    {markets === null ? <p role="status" className="text-sm text-ink-2">The queue could not be read. Are the market index and migration 014 applied?</p> : null}
    {markets?.length === 0 ? <p className="text-sm text-ink-2">No market needs a settlement step.</p> : null}
    {STAGE_ORDER.map((stage) => {
      const rows = (markets ?? []).filter((m) => settlementStage(m, now) === stage);
      return rows.length ? <Section key={stage} title={`${STAGE_TITLE[stage]} (${rows.length})`}>
        {rows.map((m) => <article key={m.marketId} className="space-y-2 border-t border-rule pt-3 text-sm first-of-type:border-t-0">
          <h3 className="font-semibold">{m.question ?? 'Question not indexed'}</h3>
          <p className="text-xs text-ink-2">
            <ExplorerLink network={network} kind="address" value={m.marketAddress} /> · closes {unixTime(m.closeTime)} · voids after {unixTime(m.voidAfter)} UTC
            {closeToVoid(m, now) ? <strong className="text-danger"> · less than 3 days left</strong> : null}
          </p>
          {m.rule ? <p className="text-xs">{m.rule}</p> : null}
          {m.sourceUrl ? <p className="text-xs">Source: <a className="underline" href={m.sourceUrl} target="_blank" rel="noopener noreferrer nofollow">{m.sourceName ?? m.sourceUrl}</a></p> : null}
          <MarketActions base={base} network={network} market={m} stage={stage} />
        </article>)}
      </Section> : null;
    })}
  </ConsoleShell>;
}
