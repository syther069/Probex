'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import {
  Blocks, CheckCheck, CircleDollarSign, Clock3, Coins, FileCheck2, FileSearch, Fingerprint, GitCompareArrows, HandCoins, ListChecks, Lock, MessagesSquare,
  Pause, Play, Save, Search, Sigma, Sparkles, TrendingUp, UserCheck,
} from 'lucide-react';
import type { Flow, FlowIcon } from '@/lib/docs-visuals';
import Button from '@/components/ui/Button';
import Chip from '@/components/ui/Chip';
import s from './docs.module.css';

const ICONS: Record<FlowIcon, typeof Search> = {
  search: MessagesSquare, draft: FileCheck2, check: ListChecks, compare: GitCompareArrows, person: UserCheck, chain: Blocks, trade: TrendingUp, ai: Sparkles,
  source: FileSearch, clock: Clock3, final: CheckCheck, claim: HandCoins, passkey: Fingerprint, usdc: CircleDollarSign, evidence: Search, median: Sigma,
  record: Save, closed: Lock, request: Coins,
};
const SECONDS = 3.2;

/** Steps on one line. Choose one, or press Play: it never moves by itself, as on the home page. */
export default function DocsFlow({ label, steps }: Flow) {
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => { if (!document.hidden) setAt((i) => (i + 1) % steps.length); }, SECONDS * 1000);
    return () => window.clearInterval(timer);
  }, [playing, steps.length]);
  const step = steps[at];

  return (
    <figure className="anim-rise my-8 rounded-xl border border-rule bg-panel p-4 shadow-card sm:p-6">
      <figcaption className="mb-5 flex items-center justify-between gap-3">
        <span className="text-sm font-semibold tracking-[-0.01em] text-ink">{label}</span>
        <Button variant="secondary" size="sm" onClick={() => setPlaying(!playing)} icon={playing ? <Pause size={14} aria-hidden /> : <Play size={14} aria-hidden />}>
          {playing ? 'Pause' : 'Play'}
        </Button>
      </figcaption>
      <div className={s.track} role="group" aria-label={label} style={{ '--n': steps.length } as CSSProperties}>
        <div className={s.rail} aria-hidden><span style={{ transform: `translateX(${(at / (steps.length - 1) - 1) * 100}%)` }} /></div>
        {steps.map((item, i) => {
          const Icon = ICONS[item.icon];
          return (
            <button
              key={item.title} type="button" aria-pressed={i === at} aria-label={`Step ${i + 1}: ${item.title}`} className={s.node}
              data-state={i === at ? 'on' : i < at ? 'done' : 'next'}
              onClick={() => { setPlaying(false); setAt(i); }}
            >
              <span className={`${s.dot} anim-pop`} style={{ animationDelay: `${i * 70}ms` }}><Icon size={18} aria-hidden /></span>
              <span className={s.name}>{item.title}</span>
            </button>
          );
        })}
      </div>
      <div className="mt-5 min-h-[104px] rounded-lg bg-sunken p-4" aria-live={playing ? 'off' : 'polite'} aria-atomic="true">
        <div key={at} className="anim-fade">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-ink-3">{String(at + 1).padStart(2, '0')}</span>
            <span className="text-[15px] font-semibold text-ink">{step.title}</span>
            <Chip>{step.who}</Chip>
          </div>
          <p className="mt-2 text-sm leading-relaxed text-ink-2">{step.text}</p>
        </div>
      </div>
    </figure>
  );
}
