import React from 'react';
import { IntentDetails } from './IntentDetails';
import type { ActivityState, HeatFlag, IntentCitation, IntentGroup, IntentStatus, XIntent } from '@/lib/x-intents-types';

/** Read-only view of one intent. The review component wraps it with the edit fields and buttons. */

export const GROUP_LABEL: Record<IntentGroup, string> = { markets: 'Crypto and markets', world: 'Politics and world', trending: 'Trending' };
const FLAG_LABEL: Record<HeatFlag, string> = {
  coordinated: 'Coordinated', new_accounts: 'New accounts', spike: 'Spike', thin_sample: 'Sample too small', single_thread: 'One thread',
};
const FLAG_STYLE: Record<HeatFlag, string> = {
  coordinated: 'border-danger/50 text-danger', new_accounts: 'border-warning/50 text-warning', spike: 'border-no/50 text-no',
  thin_sample: 'border-rule text-ink-2', single_thread: 'border-warning/50 text-warning',
};
const ACTIVITY_LABEL: Record<ActivityState, string> = {
  active: 'Active', cooling: 'Cooling', awaiting_update: 'Not seen in the last scan', stale: 'Stale: not seen for 24 h', unknown: 'Last check failed',
};
export const STATUS_STYLE: Record<IntentStatus, string> = {
  draft: 'text-warning', approved: 'text-success', rejected: 'text-ink-2', published: 'text-ink',
  failed: 'text-danger', expired: 'text-ink-2',
};
const VENUE_LABEL = { kalshi: 'Kalshi', polymarket: 'Polymarket' } as const;

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** The X lean as an honest phrase: a number only from an adequate sample. */
export function leanText(i: Pick<XIntent, 'xLean' | 'xLeanState'>): string {
  if (i.xLeanState === 'available' && i.xLean !== null) return `X leans ${pct(i.xLean)} YES`;
  if (i.xLeanState === 'insufficient' && i.xLean !== null) return `X lean ${pct(i.xLean)} YES from a sample too small to trust`;
  return 'X lean unknown';
}

function Links({ items }: { items: IntentCitation[] }) {
  return <>{items.map((c, n) => <a key={c.url} href={c.url} target="_blank" rel="noreferrer nofollow" className="text-ink underline">
    {c.title ?? (c.kind === 'x' ? `Post ${n + 1}` : `Source ${n + 1}`)}
  </a>)}</>;
}
const utcTime = (iso: string) => `${new Date(iso).toISOString().slice(11, 16)} UTC`;

export function IntentCard({ intent: i, children, onUseRewrite }: {
  intent: XIntent; children?: React.ReactNode; onUseRewrite?: (rewrite: { question: string; rule: string }) => void;
}) {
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
      <span className="text-ink">{leanText(i)}</span>
      <span className="text-ink-2">~{i.approxPosts.toLocaleString('en-US')} posts (Grok estimate)</span>
      {i.evidence ? <span className="text-ink-2">sample {i.evidence.sampleSize} posts, {i.evidence.uniqueAuthors} authors</span> : null}
      {i.activityState ? <span className="text-ink-2">
        {ACTIVITY_LABEL[i.activityState]}{i.lastVerifiedAt ? ` · verified ${new Date(i.lastVerifiedAt).toISOString().slice(0, 16).replace('T', ' ')} UTC` : ''}
      </span> : null}
      {i.venue
        ? <a href={i.venue.url} target="_blank" rel="noreferrer nofollow" className="text-ink underline">
          {VENUE_LABEL[i.venue.venue]}: {i.venue.title}{i.venue.yesPrice !== null ? ` at ${pct(i.venue.yesPrice)} YES` : ''}
        </a>
        : <span className="rounded-full border border-success/40 px-2 py-0.5 text-success">First on Probex</span>}
    </div>
    {i.heatFlags.includes('coordinated') ? <p className="mt-2 text-xs text-danger">
      Activity on this topic may be coordinated: a few accounts wrote much of the sample. Check the posts before approving.
    </p> : null}
    {i.evidence?.whyTrending ? <p className="mt-2 text-xs text-ink-2"><span className="text-ink">Why now: </span>{i.evidence.whyTrending}</p> : null}
    {i.evidence && (i.evidence.yesArguments.length || i.evidence.noArguments.length) ? <div className="mt-2 grid gap-2 text-xs sm:grid-cols-2">
      <div><p className="uppercase tracking-wider text-ink-2">Said for YES</p>
        <ul className="mt-1 list-disc pl-4 text-ink-2">{i.evidence.yesArguments.map((a) => <li key={a}>{a}</li>)}</ul></div>
      <div><p className="uppercase tracking-wider text-ink-2">Said for NO</p>
        <ul className="mt-1 list-disc pl-4 text-ink-2">{i.evidence.noArguments.map((a) => <li key={a}>{a}</li>)}</ul></div>
    </div> : null}
    {i.counterCase ? <div className="mt-2">
      <p className="text-xs uppercase tracking-wider text-ink-2">The other side</p>
      <p className="mt-1 text-ink-2">{i.counterCase}</p>
    </div> : null}
    <IntentDetails intent={i} onUseRewrite={onUseRewrite} />
    {i.citations.length ? <p className="mt-2 flex flex-wrap gap-3 text-xs">
      <span className="text-ink-2">Discovery:</span><Links items={i.citations} />
    </p> : null}
    {i.counterCitations.length ? <p className="mt-1 flex flex-wrap gap-3 text-xs">
      <span className="text-ink-2">Other side:</span><Links items={i.counterCitations} />
    </p> : null}
    <p className="mt-2 text-xs text-ink-2">Drafted by {i.model} · {new Date(i.createdAt).toISOString().slice(0, 16).replace('T', ' ')} UTC</p>
    {i.error ? <p className="mt-1 text-xs text-danger">{i.error}</p> : null}
    {i.publishedMarketId ? <a href={`/market/${i.publishedMarketId}`} className="mt-1 inline-block text-xs text-ink underline">View published market</a> : null}
    {children}
  </article>;
}
