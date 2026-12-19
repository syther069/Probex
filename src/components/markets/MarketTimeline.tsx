'use client';

import React from 'react';
import { useGlobalTime } from '@/hooks/useGlobalTime';
import { buildTimelineSteps, type StepIcon } from '@/lib/market-timeline';
import {
  CheckCircle2,
  Clock,
  Lock,
  Sparkles,
  Trophy,
  AlertOctagon,
  Scale,
  LucideIcon,
} from 'lucide-react';

interface MarketTimelineProps {
  resolutionTime: number;
  resolved: boolean;
  outcome?: string;
  status?: string;
  openedAt?: number;
  /** V2.1 only: seconds before close when trading stops. */
  tradingCutoff?: number | null;
  livenessSeconds?: number;
}

const ICONS: Record<StepIcon, LucideIcon> = {
  open: Sparkles,
  trading: Clock,
  lock: Lock,
  oracle: CheckCircle2,
  dispute: Scale,
  settle: Trophy,
  void: AlertOctagon,
};

const formatTime = (ts: number) =>
  new Date(ts * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function MarketTimeline({
  resolutionTime,
  resolved,
  outcome,
  status,
  openedAt,
  tradingCutoff,
  livenessSeconds,
}: MarketTimelineProps) {
  const now = useGlobalTime();
  const steps = buildTimelineSteps({
    resolutionTime, resolved, outcome, status, openedAt, now, tradingCutoff, livenessSeconds,
  }).map((step) => ({
    ...step,
    time: step.timestamp ? formatTime(step.timestamp) : step.label ?? '',
    Icon: ICONS[step.icon],
  }));

  const active = steps.find((step) => step.state === 'active') ?? steps.find((step) => step.state === 'cancelled') ?? null;
  // Titles carry a step number ("2. Trading"); the rail shows the order itself.
  const plain = (title: string) => title.replace(/^\d+\.\s*/, '');

  return (
    <div className="space-y-4">
      <ol className="flex flex-col gap-4 sm:flex-row sm:gap-0" aria-label="Market lifecycle">
        {steps.map((step, idx) => {
          const isComplete = step.state === 'complete';
          const isActive = step.state === 'active';
          const isStepCancelled = step.state === 'cancelled';
          const Icon = step.Icon;
          const last = idx === steps.length - 1;
          const node = isComplete ? 'border-cta bg-cta text-on-cta'
            : isActive ? 'border-cta bg-cta text-on-cta anim-live'
              : isStepCancelled ? 'border-danger bg-danger/15 text-danger'
                : 'border-rule-strong bg-panel text-ink-3';
          return (
            <li key={idx} aria-current={isActive ? 'step' : undefined} className="relative flex min-w-0 flex-1 gap-3 sm:flex-col sm:items-center sm:gap-2 sm:text-center">
              {!last && (
                <span aria-hidden className={`absolute left-3 top-7 h-[calc(100%-4px)] w-px sm:left-[calc(50%+14px)] sm:top-3 sm:h-px sm:w-[calc(100%-28px)] ${isComplete ? 'bg-cta' : 'bg-rule-strong'}`} />
              )}
              <span className={`relative z-10 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${node}`}>
                <Icon aria-hidden size={12} />
              </span>
              <span className="min-w-0">
                <span className={`block text-xs font-medium ${isActive ? 'text-ink' : isComplete ? 'text-ink-2' : 'text-ink-3'}`}>{plain(step.title)}</span>
                <span className="block font-mono text-[11px] text-ink-3 num">{step.time}</span>
                <span className="sr-only">{isComplete ? 'Done.' : isActive ? 'Now.' : isStepCancelled ? 'Cancelled.' : 'Upcoming.'} {step.desc}</span>
              </span>
            </li>
          );
        })}
      </ol>
      {active && (
        <p className="rounded-lg bg-sunken px-3 py-2 text-[13px] leading-relaxed text-ink-2" aria-hidden>
          <span className="font-medium text-ink">Now: {plain(active.title)}.</span> {active.desc}
        </p>
      )}
    </div>
  );
}
