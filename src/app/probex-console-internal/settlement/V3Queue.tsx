import type { ReactNode } from 'react';
import { canCloseEarly } from '@/lib/admin/settlement-queue';
import { V3_STAGES, type V3QueueRow } from '@/lib/admin/v3-queue';
import type { NetworkId } from '@/lib/networks';
import { disputeEndsAt, proposeBy } from '@/lib/v3-settlement';
import { ActionButton } from '../ActionConfirm';
import { ExplorerLink, Notice, Section, unixTime } from '../ConsoleShell';
import CloseForm from './CloseForm';
import ProposeForm from './ProposeForm';

const note = 'text-xs text-ink-2';
const TONE = { ok: 'text-success', check: 'text-warning', wrong: 'font-bold text-danger' } as const;

function Steps({ base, network, row }: { base: string; network: NetworkId; row: V3QueueRow }) {
  const { market: m, stage, terms, indexed, closingPrice } = row;
  const action = { base, network };
  const input = { marketId: m.marketId };
  const price = terms.kind === 'price';
  const saved = price ? <p className={note}>{closingPrice === null
    ? 'The CoinGecko price at close is not saved yet. It can be read for about a day after close.' : `CoinGecko price at close, saved: $${closingPrice}`}</p> : null;
  if (stage === 'request') return <>{saved}<ActionButton {...action} kind="market.request" input={input} label="Request resolution" tone="primary" /></>;
  if (stage === 'propose') {
    return <div className="space-y-2">
      <p className={note}>Propose before {unixTime(proposeBy(m))} UTC. After that the market can only be voided.</p>
      {saved}
      {price ? <>
        <ActionButton {...action} kind="market.propose" input={{ ...input, fromPrice: true }} label="Propose from the closing prices" tone="primary" />
        <details className="text-xs"><summary className="cursor-pointer text-ink-2">The prices do not decide it? Propose by hand</summary><ProposeForm {...action} marketId={m.marketId} /></details>
      </> : terms.kind === 'event' ? <ProposeForm {...action} marketId={m.marketId} /> : <Notice>No result can be proposed here: {terms.reason}. It can be voided after {unixTime(m.voidAfter)} UTC.</Notice>}
    </div>;
  }
  if (stage === 'dispute-window') return <p className={note}>It can be disputed until {unixTime(disputeEndsAt(m)!)} UTC, and finalized after that.</p>;
  if (stage === 'finalize') return <ActionButton {...action} kind="market.settle" input={input} label="Finalize result" tone="primary" />;
  if (stage === 'void') return <ActionButton {...action} kind="market.void" input={input} label="Void and refund both sides" tone="danger" />;
  if (stage === 'release-dispute') return <ActionButton {...action} kind="market.release" input={input} label="Close the open dispute" />;
  if (stage === 'disputed') return <p className={note}>The arbiter decides it. Without a decision it can be voided after {unixTime(m.voidAfter)} UTC.</p>;
  if (stage === 'too-late') return <p className={note}>Nothing was proposed in time. It can be voided after {unixTime(m.voidAfter)} UTC, and then every token pays 0.50 USDC.</p>;
  return indexed && canCloseEarly(indexed) ? <CloseForm {...action} intentId={indexed.intentId!} /> : null;
}

function Check({ row, network }: { row: V3QueueRow; network: NetworkId }) {
  const { check, stage, market } = row;
  if (!check) return null;
  const page = <a className="underline" href={`/market/${market.marketId}?network=${network}#rules`} target="_blank" rel="noopener noreferrer">market page</a>;
  return <p role={check.verdict === 'wrong' ? 'alert' : undefined} className={`text-xs ${TONE[check.verdict]}`}>
    {check.verdict === 'wrong' ? 'This result looks wrong. ' : check.verdict === 'ok' ? 'Checked: ' : 'Check this yourself. '}{check.text}
    {check.verdict !== 'ok' && stage === 'dispute-window' ? <> Dispute a wrong result on its {page}, from any wallet that holds the bond.</> : null}
  </p>;
}

/** The most urgent thing on the page, so the page shows it first. Null when no proposal looks wrong. */
export function wrongProposals(rows: V3QueueRow[]): string | null {
  const wrong = rows.filter((r) => r.check?.verdict === 'wrong').length;
  return wrong ? `${wrong === 1 ? 'One proposed result looks' : `${wrong} proposed results look`} wrong. Look at it now: nobody else is told.` : null;
}

/** The V3 markets that need something, and their next step. Every action reads the chain again. */
export default function V3Queue({ base, network, rows }: { base: string; network: NetworkId; rows: V3QueueRow[] }): ReactNode {
  return <>
    {rows.length === 0 ? <p className="text-sm text-ink-2">Every market is finished.</p> : null}
    {V3_STAGES.map(([stage, title]) => {
      const list = rows.filter((r) => r.stage === stage);
      return list.length ? <Section key={stage} title={`${title} (${list.length})`}>
        {list.map((r) => <article key={r.market.marketId} className="space-y-2 border-t border-rule pt-3 text-sm first-of-type:border-t-0">
          <h3 className="font-semibold">{r.terms.question ?? 'The question could not be read'}</h3>
          <p className="text-xs text-ink-2">
            <ExplorerLink network={network} kind="address" value={r.market.address} /> · closes {unixTime(r.market.closeTime)} · voids after {unixTime(r.market.voidAfter)} UTC
          </p>
          {r.indexed?.rule ? <p className="text-xs">{r.indexed.rule}</p> : null}
          {r.indexed?.sourceUrl ? <p className="text-xs">Source: <a className="underline" href={r.indexed.sourceUrl} target="_blank" rel="noopener noreferrer nofollow">{r.indexed.sourceName ?? r.indexed.sourceUrl}</a></p> : null}
          {r.indexed ? null : <p className={note}>Not on the site yet: press Update site.</p>}
          <Check row={r} network={network} />
          <Steps base={base} network={network} row={r} />
        </article>)}
      </Section> : null;
    })}
  </>;
}
