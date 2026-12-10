import React from 'react';
import type { HeatFlag, IntentGroup, IntentStatus, XIntent } from '@/lib/x-intents-types';

/** Read-only view of one intent. The review component wraps it with the edit fields and buttons. */

export const GROUP_LABEL: Record<IntentGroup, string> = { markets: 'Crypto and markets', world: 'Politics and world', trending: 'Trending' };
const FLAG_LABEL: Record<HeatFlag, string> = { coordinated: 'Coordinated', new_accounts: 'New accounts', spike: 'Spike' };
const FLAG_STYLE: Record<HeatFlag, string> = {
  coordinated: 'border-danger/50 text-danger', new_accounts: 'border-warning/50 text-warning', spike: 'border-no/50 text-no',
};
export const STATUS_STYLE: Record<IntentStatus, string> = {
  draft: 'text-warning', approved: 'text-success', rejected: 'text-ink-2', published: 'text-ink',
  failed: 'text-danger', expired: 'text-ink-2',
};
const VENUE_LABEL = { kalshi: 'Kalshi', polymarket: 'Polymarket' } as const;

const pct = (v: number) => `${Math.round(v * 100)}%`;
const utcTime = (iso: string) => `${new Date(iso).toISOString().slice(11, 16)} UTC`;

export function IntentCard({ intent: i, children }: { intent: XIntent; children?: React.ReactNode }) {
  return <article className="rounded-xl border border-rule bg-panel p-4 text-sm">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <p className="text-xs uppercase tracking-wider text-ink-2">
        {GROUP_LABEL[i.group]} · {i.category}{i.ladderStep !== null ? ` · step ${i.ladderStep}` : ''}
      </p>
      <span className={`font-mono text-xs uppercase ${STATUS_STYLE[i.status]}`}>{i.status}</span>
    </div>
    <h3 className="mt-1 font-semibold">{i.question}</h3>
    <dl className="mt-2 space-y-1 text-ink-2">
      <div><dt className="inline text-ink">Rule: </dt><dd className="inline">{i.rule}</dd></div>
      <div><dt className="inline text-ink">If unclear: </dt><dd className="inline">{i.ifUnclear}</dd></div>
      <div>
        <dt className="inline text-ink">Source: </dt>
        <dd className="inline"><a href={i.sourceUrl} target="_blank" rel="noreferrer nofollow" className="text-ink underline">{i.sourceName}</a></dd>
      </div>
      <div>
        <dt className="inline text-ink">Deadline: </dt>
        <dd className="inline">{i.deadline}{i.deadlineTime ? ` ${utcTime(i.deadlineTime)}` : ' (end of day UTC)'}</dd>
      </div>
    </dl>
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
      <span className="text-ink">Heat {Math.round(i.heat)}{i.peakHeat > i.heat ? ` (peak ${Math.round(i.peakHeat)})` : ''}</span>
      {i.heatFlags.map((f) => <span key={f} className={`rounded-full border px-2 py-0.5 ${FLAG_STYLE[f]}`}>{FLAG_LABEL[f]}</span>)}
      <span className="text-ink">X leans {pct(i.xLean)} YES</span>
      <span className="text-ink-2">~{i.approxPosts.toLocaleString('en-US')} posts (Grok estimate)</span>
      {i.venue
        ? <a href={i.venue.url} target="_blank" rel="noreferrer nofollow" className="text-ink underline">
          {VENUE_LABEL[i.venue.venue]}: {i.venue.title}{i.venue.yesPrice !== null ? ` at ${pct(i.venue.yesPrice)} YES` : ''}
        </a>
        : <span className="rounded-full border border-success/40 px-2 py-0.5 text-success">First on Probex</span>}
    </div>
    {i.heatFlags.includes('coordinated') ? <p className="mt-2 text-xs text-danger">
      Activity on this topic may be coordinated: a few accounts wrote much of the sample. Check the posts before approving.
    </p> : null}
    {i.counterCase ? <div className="mt-2">
      <p className="text-xs uppercase tracking-wider text-ink-2">The other side</p>
      <p className="mt-1 text-ink-2">{i.counterCase}</p>
    </div> : null}
    {i.citations.length ? <p className="mt-2 flex flex-wrap gap-3 text-xs">
      {i.citations.map((c, n) => <a key={c.url} href={c.url} target="_blank" rel="noreferrer nofollow" className="text-ink underline">
        {c.title ?? (c.kind === 'x' ? `Post ${n + 1}` : `Source ${n + 1}`)}
      </a>)}
    </p> : null}
    <p className="mt-2 text-xs text-ink-2">Drafted by {i.model} · {new Date(i.createdAt).toISOString().slice(0, 16).replace('T', ' ')} UTC</p>
    {i.error ? <p className="mt-1 text-xs text-danger">{i.error}</p> : null}
    {i.publishedMarketId ? <a href={`/market/${i.publishedMarketId}`} className="mt-1 inline-block text-xs text-ink underline">View published market</a> : null}
    {children}
  </article>;
}
