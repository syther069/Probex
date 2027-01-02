'use client';

import type { SwitchStep } from '@/lib/network-switch-steps';

/** Full-screen loading panel shown while the network switch runs (mainnet plan 5.2). */
export function SwitchingOverlayView({ step }: { step: SwitchStep }) {
  const percent = Math.round(((step.index + 1) / 4) * 100);
  const done = step.index === 3;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="network-switch-label"
      aria-busy={done ? 'false' : 'true'}
      className="fixed inset-0 z-[100] flex items-center justify-center bg-page/90 backdrop-blur-sm"
    >
      <div className="w-[min(360px,calc(100vw-48px))] rounded-xl border border-rule bg-panel p-6 shadow-card">
        <p id="network-switch-label" aria-live="polite" className="text-sm font-medium text-ink">{step.label}</p>
        <div
          role="progressbar"
          aria-label="Switching network"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-sunken"
        >
          <div className="h-full rounded-full bg-cta transition-transform duration-300" style={{ transform: `translateX(${percent - 100}%)` }} />
        </div>
        <p className="mt-3 text-[12px] text-ink-3">Step {step.index + 1} of 4</p>
      </div>
    </div>
  );
}
