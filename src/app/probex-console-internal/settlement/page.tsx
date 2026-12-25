import { actionsRefusal, queueMismatch } from '@/lib/admin/action-gate';
import { readLiveStates } from '@/lib/admin/chain-actions';
import { requireAdminSession } from '@/lib/admin/guard';
import {
  canCloseEarly, closeToVoid, listSettlementQueue, settlementStage, STAGE_ORDER, STAGE_TITLE, withLiveStates, type SettlementRow, type SettlementStage,
} from '@/lib/admin/settlement-queue';
import { readV3Queue } from '@/lib/admin/v3-queue';
import { consoleNetwork, networkDatabaseReady } from '@/lib/admin/views';
import { buildNetwork } from '@/lib/network-selection';
import { getNetwork, type NetworkId } from '@/lib/networks';
import { ActionButton } from '../ActionConfirm';
import { ActionList, loadActions, readOrNull } from '../ActionList';
import { ConsoleShell, ExplorerLink, NotConfigured, Notice, Section, unixTime } from '../ConsoleShell';
import ProposeForm from './ProposeForm';
import UpdateSite from './UpdateSite';
import V3Queue, { wrongProposals } from './V3Queue';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const note = 'text-xs text-ink-2';

/** The next step of one market. When the chain could not be read, a proposal still gets its button: the action checks the window. */
function MarketActions({ base, network, market: m, stage }: { base: string; network: NetworkId; market: SettlementRow; stage: SettlementStage }) {
  const action = { base, network };
  const input = { marketId: m.marketId };
  if (stage === 'void') return <ActionButton {...action} kind="market.void" input={input} label="Void and refund" tone="danger" />;
  if (stage === 'finalize' || (stage === 'proposed' && m.disputeEndsAt === null)) {
    return <ActionButton {...action} kind="market.settle" input={input} label="Finalize result" tone="primary" />;
  }
  if (stage === 'proposed') return <p className={note}>Finalize after {unixTime(m.disputeEndsAt!)} UTC, when the dispute window ends.</p>;
  if (stage === 'disputed') return <p className={note}>The arbiter decides a disputed result. Without a decision it can be voided after the void time.</p>;
  if (stage === 'open') {
    return canCloseEarly(m) ? <ActionButton {...action} kind="market.close" input={{ id: m.intentId! }} label="Close trading now" tone="danger" /> : null;
  }
  if (stage === 'request') return <ActionButton {...action} kind="market.request" input={input} label="Request resolution" tone="primary" />;
  if (stage !== 'awaiting') return null;
  if (!m.priceMarket) return <ProposeForm {...action} marketId={m.marketId} />;
  return <div className="space-y-2">
    <ActionButton {...action} kind="market.propose" input={{ ...input, fromPrice: true }} label="Propose from the closing price" tone="primary" />
    <details className="text-xs"><summary className="cursor-pointer text-ink-2">No closing price? Propose by hand</summary><ProposeForm {...action} marketId={m.marketId} /></details>
  </div>;
}

/** Every unfinished market and its next step. Nothing here happens by itself. Each action checks the chain again. */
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
  const [actions, indexed] = await Promise.all([loadActions(network), readOrNull('settlement queue', () => listSettlementQueue(network))]);
  const isV3 = getNetwork(network).markets.version === 'v3';
  const v3 = isV3 ? await readOrNull('V3 markets', () => readV3Queue(network, indexed ?? [])) : null;
  const live = !isV3 && indexed?.length ? await readOrNull('live market states', () => readLiveStates(network, indexed.map((m) => m.marketAddress))) : null;
  const markets = indexed && withLiveStates(indexed, live);
  const off = actionsRefusal(network) ?? (process.env.ENABLE_X_INTENTS_SETTLE === 'true' ? null : 'Settlement actions are off: ENABLE_X_INTENTS_SETTLE is not true.');
  const wrong = v3 && wrongProposals(v3.rows);
  return <ConsoleShell {...shell}>
    {title}
    {wrong ? <Notice>{wrong}</Notice> : null}
    {off ? <Notice>{off}</Notice> : null}
    <Section title="Site data">
      <p className={note}>The public pages show what was last read from the chain, and nothing updates them by itself. Press this after settling, and about once a day.</p>
      <UpdateSite base={base} network={network} />
    </Section>
    <ActionList base={base} network={network} actions={actions} />
    {isV3 ? <>
      <Section title="Who checks proposals">
        <p className={note}>Nobody is alerted when a result is proposed. A price result can be disputed for 2 hours, an event result for 24 hours. Open this page again in that time: it compares each price result with Chainlink.</p>
      </Section>
      {v3 ? <V3Queue base={base} network={network} rows={v3.rows} /> : <Notice>The chain could not be read, so no market is listed. Reload the page.</Notice>}
    </> : <>
    {markets === null ? <p role="status" className="text-sm text-ink-2">The queue could not be read. Are the market index and migration 014 applied?</p> : null}
    {indexed?.length && !live ? <Notice>The chain could not be read, so the list shows the states of the last update.</Notice> : null}
    {markets?.length === 0 ? <p className="text-sm text-ink-2">Every market is finished.</p> : null}
    {STAGE_ORDER.map((stage) => {
      const rows = (markets ?? []).filter((m) => settlementStage(m, now) === stage);
      if (stage === 'open') rows.sort((a, b) => a.closeTime - b.closeTime);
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
    </>}
  </ConsoleShell>;
}
