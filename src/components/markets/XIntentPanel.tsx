'use client';

import { useQuery } from '@tanstack/react-query';
import {
  formatPercent,
  gapSummary,
  xIntentBadges,
  type XIntentBadge,
  type XIntentDisplay,
  type XIntentLive,
} from '@/lib/x-intent-display';

type ViewProps = {
  intent: XIntentDisplay;
  /** The YES price the page already computes (0..1), null until it loads. */
  marketYes: number | null;
  /** The page's AI forecast for YES (0..1), null when there is none. */
  aiYes: number | null;
  live: XIntentLive | null;
};

const BADGE_STYLE: Record<XIntentBadge['key'], string> = {
  'from-x': 'border-[#DDB7FF]/40 bg-[#DDB7FF]/10 text-[#DDB7FF]',
  first: 'border-[#4FDBC8]/40 bg-[#4FDBC8]/10 text-[#4FDBC8]',
  venue: 'border-[#403947] bg-[#252229] text-[#B0ABB5]',
  coordinated: 'border-[#F3A6C8]/40 bg-[#F3A6C8]/10 text-[#F3A6C8]',
  cooling: 'border-[#403947] bg-[#252229] text-[#B0ABB5]',
};

function Badge({ badge }: { badge: XIntentBadge }) {
  const cls = `inline-flex items-center rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-bold ${BADGE_STYLE[badge.key]}`;
  return badge.href
    ? <a href={badge.href} target="_blank" rel="noreferrer nofollow" className={`${cls} underline`}>{badge.label}</a>
    : <span className={cls}>{badge.label}</span>;
}

function Side({ label, value }: { label: string; value: number | null }) {
  return <div className="p-3.5 rounded-xl bg-[#252229] border border-[#403947] space-y-1">
    <p className="font-mono text-[11px] uppercase tracking-wider text-[#B0ABB5]">{label}</p>
    <p className="font-mono text-lg font-bold text-[#F1EEF4]">{formatPercent(value)}</p>
  </div>;
}

/** X Intent details for the market page: how it settles, X vs market vs AI, the other side, badges. */
export function XIntentPanelView({ intent, marketYes, aiYes, live }: ViewProps) {
  const badges = xIntentBadges(intent, live);
  const gap = gapSummary({ x: intent.xLean, market: marketYes, ai: aiYes });
  return <section aria-label="X Intent" className="rounded-2xl border border-[#403947] bg-[#1C1B1B] p-5 lg:p-6 space-y-5 shadow-sm">
    <div className="flex flex-wrap items-center gap-2">
      {badges.map((b) => <Badge key={b.key} badge={b} />)}
    </div>

    <div className="space-y-2">
      <h3 className="font-sans text-sm font-bold text-[#F1EEF4]">How this settles</h3>
      <div className="bg-[#252229] p-4 rounded-xl border border-[#403947] text-xs sm:text-[13px] text-[#F1EEF4] leading-[1.7] space-y-2">
        <p>
          <span className="text-[#B0ABB5]">Source: </span>
          {intent.sourceUrl
            ? <a href={intent.sourceUrl} target="_blank" rel="noreferrer nofollow" className="text-[#DDB7FF] underline">{intent.sourceName ?? intent.sourceUrl}</a>
            : intent.sourceName ?? 'Not recorded'}
        </p>
        {intent.rule ? <p><span className="text-[#B0ABB5]">Rule: </span>{intent.rule}</p> : null}
        {intent.kind === 'word_watch' && intent.watchWord
          ? <p><span className="text-[#B0ABB5]">Watched word: </span><span className="font-mono">{intent.watchWord}</span></p>
          : null}
        {intent.ifUnclear ? <p>If unclear: {intent.ifUnclear}</p> : null}
        <p className="text-[#B0ABB5]">An operator proposes the result from this source after the deadline, and anyone can dispute it during the dispute window.</p>
      </div>
    </div>

    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-sans text-sm font-bold text-[#F1EEF4]">X, the market and the AI</h3>
        {gap.text ? <span className="inline-flex items-center rounded-full border border-[#F3A6C8]/40 bg-[#F3A6C8]/10 px-2.5 py-0.5 font-mono text-[11px] font-bold text-[#F3A6C8]">{gap.text}</span> : null}
      </div>
      <div className="grid grid-cols-3 gap-3">
        <Side label="X says" value={intent.xLean} />
        <Side label="Market says" value={marketYes} />
        <Side label="AI says" value={aiYes} />
      </div>
      <p className="text-[11px] text-[#B0ABB5]">Each is the chance of YES. X is the share of relevant posts expecting YES, not a forecast.</p>
    </div>

    {intent.counterCase ? <div className="space-y-2">
      <h3 className="font-sans text-sm font-bold text-[#F1EEF4]">The other side</h3>
      <div className="p-4 rounded-xl border border-[#403947] bg-[#252229] text-xs sm:text-[13px] text-[#F1EEF4] leading-[1.7] space-y-2">
        <p>{intent.counterCase}</p>
        {intent.citations.length ? <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
          {intent.citations.map((c, i) => <a key={`${c.url}-${i}`} href={c.url} target="_blank" rel="noreferrer nofollow" className="text-[#DDB7FF] underline">
            {c.title ?? (c.kind === 'x' ? `Post ${i + 1} on X` : `Source ${i + 1}`)}
          </a>)}
        </div> : null}
      </div>
    </div> : null}

    {intent.ladderId ? <p className="text-xs text-[#B0ABB5]">Part of a ladder{intent.ladderStep !== null ? ` (step ${intent.ladderStep})` : ''}.</p> : null}
  </section>;
}

/** Fetches the live heat (Coordinated, Cooling) and renders the view. The rest comes from the market's analysis. */
export default function XIntentPanel({ marketId, ...props }: Omit<ViewProps, 'live'> & { marketId: string }) {
  const { data } = useQuery({
    queryKey: ['x-intent-live', marketId],
    queryFn: async () => {
      const response = await fetch(`/api/x-intents/by-market/${encodeURIComponent(marketId)}`);
      if (!response.ok) return null;
      return (await response.json() as { live: XIntentLive | null }).live;
    },
    staleTime: 60_000, retry: 0,
  });
  return <XIntentPanelView {...props} live={data ?? null} />;
}
