import { Suspense, type ReactNode } from 'react';
import Chip, { type ChipTone } from '@/components/ui/Chip';
import Skeleton from '@/components/ui/Skeleton';
import { canCloseEarly, STAGE_TITLE, stageTimes, type SettlementRow, type SettlementStage } from '@/lib/admin/settlement-queue';
import { suggestResult } from '@/lib/admin/suggested-result';
import type { NetworkId } from '@/lib/networks';
import { ActionButton } from '../ActionConfirm';
import { ExplorerLink, unixTime } from '../ConsoleShell';
import ProposeForm from './ProposeForm';
import ResultPanel from './ResultPanel';
import Until from './Until';

const note = 'text-xs text-ink-2';
const TONE: Record<SettlementStage, ChipTone> = {
  request: 'warning', awaiting: 'warning', finalize: 'success', void: 'danger', late: 'danger', disputed: 'danger', proposed: 'info', settled: 'neutral', open: 'neutral',
};

type Props = { base: string; network: NetworkId; market: SettlementRow; stage: SettlementStage; now: number };

/** The one next step of a market. When the chain could not be read, a proposal still gets its button: the action checks the window. */
function NextStep({ base, network, market: m, stage }: Omit<Props, 'now'>): ReactNode {
  const action = { base, network };
  const input = { marketId: m.marketId };
  if (stage === 'void') return <ActionButton {...action} kind="market.void" input={input} label="Void and refund both sides" tone="danger" />;
  if (stage === 'finalize' || (stage === 'proposed' && m.disputeEndsAt === null)) {
    return <ActionButton {...action} kind="market.settle" input={input} label="Finalize result" tone="primary" />;
  }
  if (stage === 'disputed') return <p className={note}>The arbiter decides a disputed result. Without a decision it can be voided after the void time.</p>;
  if (stage === 'late') return <p className={note}>The contract accepts no result any more. After the void time it can be voided, and every token then pays 0.50 USDC.</p>;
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

async function Result({ market, now }: Pick<Props, 'market' | 'now'>) {
  return <ResultPanel suggestion={await suggestResult(market, now)} proposed={market.proposed} />;
}

const Reading = () => <div role="status" className="space-y-2 rounded-xl border border-rule bg-sunken/60 p-3">
  <p className={note}>Reading the source</p><Skeleton className="h-4 w-2/3" /><Skeleton className="h-4 w-1/2" />
</div>;

export default function MarketCard({ base, network, market: m, stage, now }: Props) {
  return <article className="space-y-3 border-t border-rule pt-4 text-sm first-of-type:border-t-0 first-of-type:pt-0">
    <div className="space-y-1">
      <Chip tone={TONE[stage]}>{STAGE_TITLE[stage]}</Chip>
      <h3 className="font-semibold">{m.question ?? 'Question not indexed'}</h3>
    </div>
    <ul className={`space-y-0.5 ${note}`}>
      {stageTimes(m, stage, now).map((t) => <li key={t.text}>{t.text} <Until at={t.at} now={now} refresh={t.changesStage} /> ({unixTime(t.at)} UTC)</li>)}
    </ul>
    {stage === 'open' ? null : <Suspense fallback={<Reading />}><Result market={m} now={now} /></Suspense>}
    {m.rule ? <p className="text-xs">{m.rule}</p> : null}
    <p className={note}>
      {m.sourceUrl ? <>Source: <a className="underline" href={m.sourceUrl} target="_blank" rel="noopener noreferrer nofollow">{m.sourceName ?? m.sourceUrl}</a> · </> : null}
      <ExplorerLink network={network} kind="address" value={m.marketAddress} /> · closed or closes {unixTime(m.closeTime)} UTC
    </p>
    <NextStep base={base} network={network} market={m} stage={stage} />
  </article>;
}
