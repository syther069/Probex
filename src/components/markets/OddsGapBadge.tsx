import type { LiveMarketSource } from '@/lib/markets/liveMarketTypes';
import { oddsGap } from '@/lib/markets/venue-match';

const VENUE_LABEL: Record<string, string> = { polymarket: 'Polymarket', kalshi: 'Kalshi', manifold: 'Manifold', internal: 'ArcSignal' };
export const venueLabel = (source: string) => VENUE_LABEL[source] ?? source;

/**
 * Venues-disagree detector badge (rebuild plan Phase 3): the same question priced on several venues, and the gap
 * between the highest and lowest YES price in points. `possibleMatch` marks an automatic match no operator has
 * confirmed yet; public pages only show confirmed matches.
 */
export function OddsGapBadge(props: { venues: { source: LiveMarketSource; price: number }[]; possibleMatch?: boolean }) {
  const gap = oddsGap({ members: props.venues.map((v) => ({ ...v, liveMarketId: v.source, url: '' })) });
  if (!gap) return null;
  return (
    <div className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-[#f2c66d]/30 bg-[#f2c66d]/10 px-2.5 py-1 font-mono text-xs text-[#f1eef4]">
      <span className="font-bold text-[#f2c66d]">Odds gap {gap.gapPoints} pts</span>
      <span className="text-[#b0abb5]">YES price:</span>
      {props.venues.map((v) => (
        <span key={v.source} className="tabular-nums">{venueLabel(v.source)} {Math.round(v.price * 100)}%</span>
      ))}
      {props.possibleMatch ? <span className="text-[#b0abb5]">(possible match)</span> : null}
    </div>
  );
}
