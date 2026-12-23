'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import type { AISignal, SignalCoverageRecord } from '@/lib/signal-intelligence/types';
import type { SignalAnchorRecord } from '@/lib/signal-intelligence/anchors';
import type { TrackRecordEntry } from '@/lib/market-insight';
import type { XPulse } from '@/lib/x-pulse-shared';
import Switch from '@/components/ui/Switch';
import { cx } from '@/components/ui/cx';
import { generationMessage, SignalCard, SIGNAL_DISCLAIMER, summarizeSignals, TrackRecordNote, XPulseCard } from './SignalIntelligence';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import { networkPath, buildNetwork } from '@/lib/network-selection';

const pct = (v: number) => `${Math.round(v * 100)}%`;
const clamp = (v: number) => Math.min(100, Math.max(0, v * 100));

/** "4 of 4 agents lean YES": how many agents sit on the median's side of 50%. */
export function leanLine(signals: Pick<AISignal, 'probability'>[]): string | null {
  if (!signals.length) return null;
  const sorted = signals.map((s) => s.probability).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  if (median === 0.5) return `${signals.length} agents, split at 50%`;
  const side = median > 0.5 ? 'YES' : 'NO';
  const agree = signals.filter((s) => (side === 'YES' ? s.probability > 0.5 : s.probability < 0.5)).length;
  return `${agree} of ${signals.length} agent${signals.length === 1 ? '' : 's'} lean ${side}`;
}

/** One agent at a glance: its chance of YES as a dot inside its own uncertainty band, and its main reason. */
export function AgentCard({ signal: s, open, onToggle, index }: { signal: AISignal; open: boolean; onToggle: () => void; index: number }) {
  const [lo, hi] = s.confidenceRange;
  const delay = `${200 + index * 120}ms`;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-controls={`agent-record-${s.id}`}
      className={cx(
        'group w-full min-w-0 rounded-xl border bg-panel p-4 text-left transition-[border-color,transform] duration-150',
        'hover:-translate-y-px hover:border-rule-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta',
        open ? 'border-ai/50' : 'border-rule',
      )}
    >
      <span className="flex items-start justify-between gap-3">
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium text-ink">{s.agentName.replace(/ Agent$/, '')}</span>
          <span className="block truncate text-xs text-ink-3">{s.modelProvider} · {s.modelName}</span>
        </span>
        <span className="font-mono text-lg font-semibold text-ai num">{pct(s.probability)}</span>
      </span>
      <span className="relative my-3 block h-1.5 rounded-full bg-sunken" aria-hidden>
        <span className="anim-grow absolute inset-y-0 rounded-full bg-ai/30" style={{ left: `${clamp(lo)}%`, width: `${Math.max(0, clamp(hi) - clamp(lo))}%`, animationDelay: delay }} />
        <span className="anim-pop absolute -top-[3px] h-3 w-3 -translate-x-1/2 rounded-full bg-ai ring-2 ring-panel" style={{ left: `${clamp(s.probability)}%`, animationDelay: delay }} />
      </span>
      <span className="sr-only">Uncertainty range {pct(lo)} to {pct(hi)}.</span>
      {s.supportingFactors[0] && <span className="line-clamp-2 block text-xs leading-relaxed text-ink-2">{s.supportingFactors[0]}</span>}
      <span className="mt-2 inline-flex items-center gap-1 text-xs text-ink-3 group-hover:text-ink">
        {open ? 'Hide full record' : 'Full reasoning and sources'}
        <ChevronDown aria-hidden size={13} className={cx('transition-transform duration-200', open && 'rotate-180')} />
      </span>
    </button>
  );
}

/**
 * Why the AI thinks so: the agents as compact cards (median, each agent's band and main reason), the honest track
 * record, the X Pulse, and every agent's full audit record one tap away.
 */
export default function AgentForecasts({ marketId, initialSignals, initialCoverage, marketYesProbability }: {
  marketId: string;
  initialSignals?: AISignal[];
  initialCoverage?: SignalCoverageRecord;
  marketYesProbability?: number | null;
}) {
  const { id: network } = useTradeNetwork();
  const query = useQuery({ queryKey: ['market-signals', network, marketId], queryFn: async () => {
    const response = await fetch(networkPath(`/api/markets/${encodeURIComponent(marketId)}/signals`, network));
    if (!response.ok) throw new Error('Signal records unavailable');
    return await response.json() as { signals: AISignal[]; coverage: SignalCoverageRecord | null; anchors?: SignalAnchorRecord[]; pulse?: XPulse | null };
  }, initialData: initialSignals ? { signals: initialSignals, coverage: initialCoverage ?? null } : undefined,
    staleTime: 15_000, refetchInterval: 15_000, retry: 1 });
  const record = useQuery({ queryKey: ['ai-leaderboard-summary'], queryFn: async () => {
    const response = await fetch('/api/ai/leaderboard');
    if (!response.ok) throw new Error('Track record unavailable');
    return (await response.json() as { leaderboard: TrackRecordEntry[] }).leaderboard;
  // The record is scored on the build network's settled markets.
  }, staleTime: 60_000, retry: 0, enabled: network === buildNetwork() });
  const [openId, setOpenId] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  // Scoreboard baselines (X crowd, market price) live on the leaderboard, not in the AI panel.
  const signals = (query.data?.signals ?? []).filter((s) => !s.agentId.startsWith('baseline-'));
  const anchors = new Map((query.data?.anchors ?? []).map((a) => [a.signalId, a]));
  const consensus = summarizeSignals(signals);
  const lean = leanLine(signals);
  const emptyState = generationMessage(query.data?.coverage ?? initialCoverage);
  const marketYes = typeof marketYesProbability === 'number' ? marketYesProbability : null;
  const detailed = showAll ? signals : signals.filter((s) => s.id === openId);

  return (
    <div className="space-y-4">
      {consensus && (
        <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm text-ink-2">
          <span>Median <strong className="font-mono font-semibold text-ai num">{pct(consensus.median)}</strong> YES</span>
          <span aria-hidden>·</span>
          <span>Range <span className="font-mono text-ink num">{pct(consensus.minimum)}–{pct(consensus.maximum)}</span></span>
          {lean && <><span aria-hidden>·</span><span>{lean}</span></>}
        </p>
      )}

      {query.isPending ? (
        <p role="status" className="animate-pulse text-sm text-ink-2">Loading auditable signals…</p>
      ) : query.isError ? (
        <div role="alert" className="rounded-xl border border-rule p-4 text-sm">
          <p>Signal records are temporarily unavailable.</p>
          <button type="button" onClick={() => void query.refetch()} className="mt-2 text-ink underline">Retry</button>
        </div>
      ) : signals.length ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            {signals.map((s, i) => (
              <AgentCard key={s.id} signal={s} index={i} open={showAll || openId === s.id}
                onToggle={() => { setShowAll(false); setOpenId((id) => (id === s.id ? null : s.id)); }} />
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-ink-3">The dot is the agent&apos;s forecast, the band its own uncertainty. Bands are not validated intervals.</p>
            <Switch checked={showAll} onChange={(next) => { setShowAll(next); setOpenId(null); }} label="Show every full record" />
          </div>
          {detailed.map((s) => (
            <div key={s.id} id={`agent-record-${s.id}`} className="anim-rise">
              <SignalCard signal={s} anchor={anchors.get(s.id)} />
            </div>
          ))}
        </>
      ) : (
        <div className="rounded-xl border border-rule p-4">
          <h3 className="text-sm font-medium">{emptyState.title}</h3>
          <p className="mt-1 text-sm text-ink-2">{emptyState.message}</p>
        </div>
      )}

      {record.data ? <TrackRecordNote entries={record.data} /> : null}
      {query.data?.pulse ? <XPulseCard pulse={query.data.pulse} marketYes={marketYes} aiYes={consensus?.median ?? null} /> : null}
      <p className="text-xs leading-relaxed text-ink-3">{SIGNAL_DISCLAIMER}</p>
    </div>
  );
}
