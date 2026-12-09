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

  return (
    <section className="rounded-2xl border border-[#403947] bg-[#1C1B1B] p-5 lg:p-6 space-y-5 shadow-sm">
      <div className="border-b border-[#403947]/70 pb-4">
        <h3 className="font-display text-[20px] leading-[28px] font-semibold tracking-tight text-[#F1EEF4]">
          Market Lifecycle Timeline
        </h3>
        <p className="font-sans text-[13px] leading-[18px] text-[#B0ABB5] mt-0.5">
          Step-by-step verification, expiration lock, and settlement progression
        </p>
      </div>

      <div className="relative pl-6 sm:pl-7 space-y-6 before:absolute before:left-3 before:top-2 before:bottom-2 before:w-[2px] before:bg-[#403947]/60">
        {steps.map((step, idx) => {
          const isComplete = step.state === 'complete';
          const isActive = step.state === 'active';
          const isStepCancelled = step.state === 'cancelled';
          const Icon = step.Icon;

          let nodeClass = 'border-[#403947] bg-[#252229] text-[#B0ABB5]';
          let titleClass = 'text-[#B0ABB5]';

          if (isComplete) {
            nodeClass = 'border-[#4FDBC8] bg-[#4FDBC8]/15 text-[#4FDBC8]';
            titleClass = 'text-[#F1EEF4]';
          } else if (isActive) {
            nodeClass = 'border-[#F2C66D] bg-[#F2C66D]/20 text-[#F2C66D] ring-4 ring-[#F2C66D]/15 animate-pulse';
            titleClass = 'text-[#F2C66D] font-bold';
          } else if (isStepCancelled) {
            nodeClass = 'border-[#FFB4AB] bg-[#FFB4AB]/20 text-[#FFB4AB]';
            titleClass = 'text-[#FFB4AB]';
          }

          return (
            <div key={idx} className="relative group">
              {/* Step indicator node */}
              <div
                className={`absolute -left-6 sm:-left-7 top-0.5 flex items-center justify-center w-6 h-6 rounded-full border text-xs transition-all duration-140 ${nodeClass}`}
                aria-label={`Step status: ${step.state}`}
              >
                <Icon size={12} />
              </div>

              {/* Step details */}
              <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-1">
                <h4 className={`text-sm font-sans font-semibold tracking-tight ${titleClass}`}>
                  {step.title}
                </h4>
                <span className="font-mono text-xs text-[#B0ABB5] tabular-nums shrink-0">
                  {step.time}
                </span>
              </div>
              <p className="font-sans text-[13px] leading-[18px] text-[#B0ABB5]/90 mt-0.5">
                {step.desc}
              </p>
            </div>
          );
        })}
      </div>
    </section>
  );
}
