'use client';

import { useQuery } from '@tanstack/react-query';
import {
  formatPercent,
  gapSummary,
  leanNote,
  xIntentBadges,
  type XIntentBadge,
  type XIntentDisplay,
  type XIntentLive,
} from '@/lib/x-intent-display';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import { networkPath } from '@/lib/network-selection';

type ViewProps = {
  intent: XIntentDisplay;
  /** The YES price the page already computes (0..1), null until it loads. */
  marketYes: number | null;
  /** The page's AI forecast for YES (0..1), null when there is none. */
  aiYes: number | null;
  live: XIntentLive | null;
};

const BADGE_STYLE: Record<XIntentBadge['key'], string> = {
  'from-x': 'border-rule-strong bg-sunken text-ink',
  pick: 'border-rule-strong bg-sunken text-ink',
  first: 'border-info/40 bg-info/10 text-info',
  venue: 'border-rule bg-sunken text-ink-2',
  coordinated: 'border-warning/40 bg-warning/10 text-warning',
  cooling: 'border-rule bg-sunken text-ink-2',
  awaiting: 'border-rule bg-sunken text-ink-2',
};

function Badge({ badge }: { badge: XIntentBadge }) {
  const cls = `inline-flex items-center rounded-full border px-2.5 py-0.5 font-mono text-xs font-bold ${BADGE_STYLE[badge.key]}`;
  return badge.href
    ? <a href={badge.href} target="_blank" rel="noreferrer nofollow" className={`${cls} underline`}>{badge.label}</a>
    : <span className={cls}>{badge.label}</span>;
}

function Side({ label, value, note = null }: { label: string; value: number | null; note?: string | null }) {
  return <div className="p-3.5 rounded-xl bg-sunken border border-rule space-y-1">
    <p className="font-mono text-xs text-ink-2">{label}</p>
    <p className="font-mono text-lg font-bold text-ink">{formatPercent(value)}</p>
    {value === null && note ? <p className="font-mono text-xs text-ink-2">{note}</p> : null}
  </div>;
}

/** X Intent details for the market page: how it settles, X vs market vs AI, the other side, badges. */
export function XIntentPanelView({ intent, marketYes, aiYes, live }: ViewProps) {
  const badges = xIntentBadges(intent, live);
  const gap = gapSummary({ x: intent.xLean, market: marketYes, ai: aiYes });
  return <section aria-label="X Intent" className="rounded-xl border border-rule bg-panel p-5 lg:p-6 space-y-5">
    <div className="flex flex-wrap items-center gap-2">
      {badges.map((b) => <Badge key={b.key} badge={b} />)}
    </div>

    <div className="space-y-2">
      <h3 className="font-sans text-sm font-bold text-ink">How this settles</h3>
      <div className="bg-sunken p-4 rounded-xl border border-rule text-xs sm:text-[13px] text-ink leading-[1.7] space-y-2">
        <p>
          <span className="text-ink-2">Source: </span>
          {intent.sourceUrl
            ? <a href={intent.sourceUrl} target="_blank" rel="noreferrer nofollow" className="text-ink underline">{intent.sourceName ?? intent.sourceUrl}</a>
            : intent.sourceName ?? 'Not recorded'}
        </p>
        {intent.rule ? <p><span className="text-ink-2">Rule: </span>{intent.rule}</p> : null}
        {intent.kind === 'word_watch' && intent.watchWord
          ? <p><span className="text-ink-2">Watched word: </span><span className="font-mono">{intent.watchWord}</span></p>
          : null}
        {intent.ifUnclear ? <p>If unclear: {intent.ifUnclear}</p> : null}
        <p className="text-ink-2">An operator proposes the result from this source after the deadline, and anyone can dispute it during the dispute window.</p>
      </div>
    </div>

    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-sans text-sm font-bold text-ink">X, the market and the AI</h3>
        {gap.text ? <span className="inline-flex items-center rounded-full border border-ai/40 bg-ai-subtle px-2.5 py-0.5 font-mono text-xs font-bold text-ai">{gap.text}</span> : null}
      </div>
      <div className="grid grid-cols-3 gap-3">
        <Side label="X says" value={intent.xLean} note={leanNote(intent.xLeanState)} />
        <Side label="Market says" value={marketYes} />
        <Side label="AI says" value={aiYes} />
      </div>
      <p className="text-xs text-ink-2">Each is the chance of YES. X is the share of relevant posts expecting YES, not a forecast.</p>
    </div>

    {intent.counterCase ? <div className="space-y-2">
      <h3 className="font-sans text-sm font-bold text-ink">The other side</h3>
      <div className="p-4 rounded-xl border border-rule bg-sunken text-xs sm:text-[13px] text-ink leading-[1.7] space-y-2">
        <p>{intent.counterCase}</p>
        {intent.citations.length ? <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
          {intent.citations.map((c, i) => <a key={`${c.url}-${i}`} href={c.url} target="_blank" rel="noreferrer nofollow" className="text-ink underline">
            {c.title ?? (c.kind === 'x' ? `Post ${i + 1} on X` : `Source ${i + 1}`)}
          </a>)}
        </div> : null}
      </div>
    </div> : null}

    {intent.ladderId ? <p className="text-xs text-ink-2">Part of a ladder{intent.ladderStep !== null ? ` (step ${intent.ladderStep})` : ''}.</p> : null}
  </section>;
}

/** The live heat read (Coordinated, Cooling) for an X Intent market; null until it loads or when there is none. */
export function useXIntentLive(marketId: string): XIntentLive | null {
  const { id: network } = useTradeNetwork();
  const { data } = useQuery({
    queryKey: ['x-intent-live', network, marketId],
    queryFn: async () => {
      const response = await fetch(networkPath(`/api/x-intents/by-market/${encodeURIComponent(marketId)}`, network));
      if (!response.ok) return null;
      return (await response.json() as { live: XIntentLive | null }).live;
    },
    staleTime: 60_000, retry: 0,
  });
  return data ?? null;
}

/** Where the market came from (From X, First on Probex or a similar venue market) and its live heat, as badges. */
export function XIntentOriginView({ intent, live }: { intent: XIntentDisplay; live: XIntentLive | null }) {
  return <div className="flex flex-wrap items-center gap-2">{xIntentBadges(intent, live).map((b) => <Badge key={b.key} badge={b} />)}</div>;
}

export function XIntentOrigin({ marketId, intent }: { marketId: string; intent: XIntentDisplay }) {
  return <XIntentOriginView intent={intent} live={useXIntentLive(marketId)} />;
}

/** The strongest case against the market's framing, with its citations. Renders nothing without one. */
export function XIntentOtherSide({ intent }: { intent: XIntentDisplay }) {
  if (!intent.counterCase) return null;
  return <div className="space-y-2">
    <p className="text-sm leading-relaxed text-ink">{intent.counterCase}</p>
    {intent.citations.length ? <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
      {intent.citations.map((c, i) => <a key={`${c.url}-${i}`} href={c.url} target="_blank" rel="noreferrer nofollow" className="text-ink underline decoration-rule-strong underline-offset-2 hover:decoration-ink">
        {c.title ?? (c.kind === 'x' ? `Post ${i + 1} on X` : `Source ${i + 1}`)}
      </a>)}
    </div> : null}
    {intent.ladderId ? <p className="text-xs text-ink-2">Part of a ladder{intent.ladderStep !== null ? ` (step ${intent.ladderStep})` : ''}.</p> : null}
  </div>;
}

/** Fetches the live heat (Coordinated, Cooling) and renders the view. The rest comes from the market's analysis. */
export default function XIntentPanel({ marketId, ...props }: Omit<ViewProps, 'live'> & { marketId: string }) {
  return <XIntentPanelView {...props} live={useXIntentLive(marketId)} />;
}
