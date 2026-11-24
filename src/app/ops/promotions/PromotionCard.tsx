import { OddsGapBadge, venueLabel } from '@/components/markets/OddsGapBadge';
import type { PromotionCandidate } from '@/lib/markets/promotion-queue';

const STATUS_STYLE: Record<PromotionCandidate['status'], string> = {
  queued: 'text-[#f2c66d]', approved: 'text-[#4fdbc8]', publishing: 'text-[#4fdbc8]', rejected: 'text-[#b0abb5]', published: 'text-[#ddb7ff]',
  failed: 'text-[#ffb4ab]', expired: 'text-[#b0abb5]',
};
const LEVEL_STYLE = { pass: 'text-[#4fdbc8]', warn: 'text-[#f2c66d]', fail: 'text-[#ffb4ab]' } as const;
const LEVEL_MARK = { pass: 'OK', warn: 'Check', fail: 'Blocks' } as const;

/** Venue-provided URLs are linked only over https. */
const safeHref = (url: string) => { try { return new URL(url).protocol === 'https:' ? url : undefined; } catch { return undefined; } };

/** One promotion candidate for operator review. Presentational; PromotionReview wires the calls. */
export function PromotionCard(props: {
  candidate: PromotionCandidate;
  busy: boolean;
  confirmMatch: boolean;
  onConfirmMatch: (value: boolean) => void;
  onDecide: (decision: 'approved' | 'rejected' | 'retry') => void;
}) {
  const c = props.candidate;
  const waiting = c.status === 'queued';
  const venues = c.venuePrice === null ? [] : [{ source: c.source, price: c.venuePrice }, ...c.otherVenues.map((v) => ({ source: v.source, price: v.price }))];
  return (
    <article className="rounded-xl border border-[#403947] bg-[#1c1b1b] p-4 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold">{c.question}</h2>
        <span className={`font-mono text-xs uppercase ${STATUS_STYLE[c.status]}`}>{c.status}</span>
      </div>
      <p className="mt-1 text-xs text-[#b0abb5]">
        {venueLabel(c.source)} · {c.category} · YES price {c.venuePrice === null ? 'unknown' : `${Math.round(c.venuePrice * 100)}%`}
        {' '}· {safeHref(c.sourceUrl)
          ? <a href={safeHref(c.sourceUrl)} target="_blank" rel="noreferrer nofollow" className="text-[#ddb7ff] underline">{c.sourceUrl}</a>
          : <span>{c.sourceUrl}</span>}
      </p>
      {venues.length > 1 ? (
        <div className="mt-2 space-y-1">
          <OddsGapBadge venues={venues} possibleMatch={!c.matchConfirmed} />
          <ul className="space-y-0.5 text-xs text-[#b0abb5]">
            {c.otherVenues.map((v) => (
              <li key={v.liveMarketId}>
                {venueLabel(v.source)} {Math.round(v.price * 100)}%: {v.question ?? 'question not recorded'}{' '}
                {safeHref(v.url) ? <a href={safeHref(v.url)} target="_blank" rel="noreferrer nofollow" className="text-[#ddb7ff] underline">{v.url}</a> : null}
              </li>
            ))}
          </ul>
          {waiting ? (
            <label className="flex items-center gap-2 text-xs text-[#b0abb5]">
              <input type="checkbox" checked={props.confirmMatch} onChange={(e) => props.onConfirmMatch(e.target.checked)} />
              Same question on the other venues? (only confirmed matches are shown publicly)
            </label>
          ) : null}
        </div>
      ) : null}
      <ul className="mt-2 space-y-0.5 text-xs">
        {c.quality.checks.map((check) => (
          <li key={check.id}><span className={`font-mono font-bold ${LEVEL_STYLE[check.level]}`}>{LEVEL_MARK[check.level]}</span> {check.reason}</li>
        ))}
      </ul>
      <p className="mt-1 text-xs text-[#b0abb5]">
        Closes {c.closeTime ? new Date(c.closeTime).toUTCString() : 'unknown'} · Resolves by {c.resolutionSource ?? 'not reported'}
      </p>
      {c.lastError ? <p className="mt-1 text-xs text-[#ffb4ab]">{c.lastError}</p> : null}
      {c.publishedMarketId ? <a href={`/market/${c.publishedMarketId}`} className="mt-1 inline-block text-xs text-[#ddb7ff] underline">View market on Arc</a> : null}
      {waiting ? (
        <div className="mt-3 flex gap-2">
          <button type="button" disabled={props.busy || c.quality.blocked} onClick={() => props.onDecide('approved')}
            className="rounded-lg bg-[#4fdbc8] px-3 py-1.5 text-xs font-bold text-[#131313] disabled:opacity-40">Approve</button>
          <button type="button" disabled={props.busy} onClick={() => props.onDecide('rejected')}
            className="rounded-lg border border-[#403947] px-3 py-1.5 text-xs font-bold text-[#b0abb5] disabled:opacity-45">Reject</button>
        </div>
      ) : null}
      {c.status === 'failed' ? (
        <div className="mt-3">
          <button type="button" disabled={props.busy} onClick={() => props.onDecide('retry')}
            className="rounded-lg border border-[#ddb7ff]/40 px-3 py-1.5 text-xs font-bold text-[#ddb7ff] disabled:opacity-45">Retry</button>
        </div>
      ) : null}
    </article>
  );
}
