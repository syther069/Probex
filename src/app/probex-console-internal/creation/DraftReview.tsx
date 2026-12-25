'use client';

import React from 'react';
import type { NetworkId } from '@/lib/networks';
import type { Buzz, MarketDraft } from '@/lib/trend-drafts-shared';
import { formatDateTime } from '@/lib/format-time';
import { ActionButton } from '../ActionConfirm';

type Draft = MarketDraft & { expired: boolean };

const STATUS_STYLE: Record<MarketDraft['status'], string> = {
  draft: 'text-warning', approved: 'text-success', rejected: 'text-ink-2', published: 'text-ink', failed: 'text-danger',
};
const BUZZ_STYLE: Record<Buzz, string> = {
  quiet: 'border-rule text-ink-2', active: 'border-success/40 text-success', surging: 'border-no/50 text-no',
};
const BUZZ_LABEL: Record<Buzz, string> = { quiet: 'Quiet', active: 'Active', surging: 'Surging' };

/** How far the live price has moved since the draft, as a signed percent. */
export function priceDrift(reference: number, live: number | undefined): number | null {
  if (!live || !reference) return null;
  return Math.round(((live - reference) / reference) * 1000) / 10;
}

export default function DraftReview({ base, network, drafts, prices, canAsk = true }: { base: string; network: NetworkId; drafts: Draft[]; prices: Record<string, number>; /** The xAI key is set. */ canAsk?: boolean }) {
  const expiredCount = drafts.filter((d) => d.expired).length;
  const action = { base, network };

  return <div className="space-y-4">
    <div className="flex flex-wrap gap-2">
      <ActionButton {...action} kind="draft.generate" input={{}} label="Ask Grok for ideas (paid)" disabled={!canAsk} />
      {expiredCount ? <ActionButton {...action} kind="draft.reject-expired" input={{}} label={`Reject ${expiredCount} expired`} /> : null}
    </div>
    {canAsk ? null : <p className="text-xs text-ink-2">Asking Grok is off: XAI_API_KEY is not set on this deployment.</p>}
    {drafts.length === 0 ? <p className="text-sm text-ink-2">No drafts yet.</p> : null}
    {drafts.map((d) => {
      const drift = priceDrift(d.referencePrice, prices[d.symbol]);
      const waiting = d.status === 'draft' && !d.expired;
      return <article key={d.id} className={`rounded-xl border bg-panel p-4 text-sm ${d.expired ? 'border-rule opacity-60' : 'border-rule'}`}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-semibold">Will {d.symbol} be at or above ${d.threshold.toLocaleString('en-US')} in {d.horizonHours}h?</h2>
          <span className={`font-mono text-xs uppercase ${STATUS_STYLE[d.status]}`}>{d.expired ? 'expired' : d.status}</span>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          {d.buzz ? <span className={`rounded-full border px-2 py-0.5 ${BUZZ_STYLE[d.buzz]}`}>{BUZZ_LABEL[d.buzz]} on X</span> : null}
          {d.lean !== null ? <span className="text-ink">X leans {Math.round(d.lean * 100)}% YES at this level</span> : null}
          {d.postCount !== null ? <span className="text-ink-2">~{d.postCount} posts</span> : null}
          {d.score !== null ? <span className="text-ink-2">score {d.score}</span> : null}
        </div>
        <p className="mt-2 text-ink-2">Why X is debating it: {d.reason}</p>
        <p className="mt-1 text-xs text-ink-2">
          Price when drafted ${d.referencePrice.toLocaleString('en-US', { maximumFractionDigits: 4 })}
          {prices[d.symbol] ? ` · now $${prices[d.symbol].toLocaleString('en-US', { maximumFractionDigits: 4 })}` : ''}
          {drift !== null ? <span className={Math.abs(drift) > 3 ? ' text-danger' : ''}> ({drift > 0 ? '+' : ''}{drift}%{Math.abs(drift) > 3 ? ', moved a lot since drafting' : ''})</span> : null}
          {' '}· Settles on CoinGecko · {formatDateTime(d.createdAt)}
        </p>
        {d.citations.length ? <p className="mt-1 flex flex-wrap gap-3 text-xs">{d.citations.map((c, i) => <a key={c.url} href={c.url} target="_blank" rel="noreferrer nofollow" className="text-ink underline">Post {i + 1}</a>)}</p> : null}
        {d.lastError ? <p className="mt-1 text-xs text-danger">{d.lastError}</p> : null}
        {d.expired ? <p className="mt-1 text-xs text-ink-2">Older than 12 hours, so it can no longer be approved. Prices move; ask Grok for fresh ideas.</p> : null}
        {d.publishedMarketId ? <a href={`/market/${d.publishedMarketId}`} className="mt-1 inline-block text-xs text-ink underline">View published market</a> : null}
        {d.status === 'draft' ? <div className="mt-3 flex flex-wrap gap-2">
          <ActionButton {...action} kind="draft.approve" input={{ id: d.id }} label="Approve" tone="primary" disabled={!waiting} />
          <ActionButton {...action} kind="draft.reject" input={{ id: d.id }} label="Reject" />
        </div> : null}
      </article>;
    })}
  </div>;
}
