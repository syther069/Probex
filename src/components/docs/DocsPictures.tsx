/** Docs pictures with nothing to press: plain markup, animated by CSS when the page opens. */
import { ArrowDown, Blocks, Database, Fingerprint, MonitorSmartphone, Sparkles, TrendingUp, Wallet } from 'lucide-react';
import { MarketScale } from '@/components/markets/MarketScale';
import Chip, { type ChipTone } from '@/components/ui/Chip';
import { ROADMAP, roadmapId } from '@/lib/docs-visuals';
import s from './docs.module.css';

const TONES: Record<(typeof ROADMAP)[number]['label'], ChipTone> = { 'Live now': 'success', 'In progress': 'ai', Next: 'info', Later: 'neutral', Exploring: 'neutral' };

export function DocsRoadmap() {
  return (
    <ol className={`${s.road} my-8 space-y-10`}>
      {ROADMAP.map((stage, i) => (
        <li key={stage.label} className="anim-rise relative" style={{ animationDelay: `${i * 130}ms` }}>
          <span aria-hidden className={`${s.roadDot} ${i === 0 ? 'anim-live' : ''}`} data-on={i === 0} />
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 id={roadmapId(stage.label)} className="scroll-mt-32 lg:scroll-mt-24 text-xl font-semibold tracking-[-0.02em] text-ink">{stage.label}</h2>
            <Chip tone={TONES[stage.label]}>{stage.note}</Chip>
          </div>
          <ul className="mt-4 grid gap-3 sm:grid-cols-2">
            {stage.items.map((item) => (
              <li key={item.title} className="rounded-xl border border-rule bg-panel p-4 transition-colors duration-200 hover:border-rule-strong">
                <p className="text-[15px] font-semibold text-ink">{item.title}</p>
                <p className="mt-1 text-sm leading-relaxed text-ink-2">{item.text}</p>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}

const LAYERS = [
  { title: 'What you use', items: [[MonitorSmartphone, 'Probex website', 'Shows markets and prepares your trades'], [Fingerprint, 'Passkey account', 'Circle smart account'], [Wallet, 'Your own wallet', 'MetaMask, Rabby and others']] },
  { title: 'What helps', items: [[Database, 'Database', 'A fast copy, never the truth'], [Sparkles, 'xAI Grok', 'Drafts questions and forecasts'], [TrendingUp, 'CoinGecko', 'Closing prices']] },
  { title: 'What decides', items: [[Blocks, 'Contracts on Arc', 'Hold the USDC, the shares, the rules and the results']] },
] as const;

export function DocsArchitecture() {
  return (
    <figure className="my-8 rounded-xl border border-rule bg-panel p-4 shadow-card sm:p-6">
      <figcaption className="mb-4 text-sm font-semibold tracking-[-0.01em] text-ink">The parts of Probex</figcaption>
      {LAYERS.map((layer, i) => (
        <div key={layer.title} className="anim-rise" style={{ animationDelay: `${i * 140}ms` }}>
          {i > 0 && <ArrowDown aria-hidden size={16} className="mx-auto my-2 text-ink-3" />}
          <div className={`rounded-lg p-4 ${i === 2 ? 'bg-select' : 'bg-sunken'}`}>
            <p className="mb-3 text-xs font-medium text-ink-2">{layer.title}</p>
            <ul className="grid gap-3 sm:auto-cols-fr sm:grid-flow-col">
              {layer.items.map(([Icon, name, text]) => (
                <li key={name} className="flex items-start gap-2.5">
                  <Icon aria-hidden size={17} className="mt-0.5 shrink-0 text-ink" />
                  <span className="min-w-0 text-sm"><span className="block font-semibold text-ink">{name}</span><span className="block text-xs leading-snug text-ink-2">{text}</span></span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ))}
    </figure>
  );
}

/** The app's own scale, with made-up numbers that are marked as an example. */
export function DocsThreeNumbers() {
  return (
    <figure className="anim-rise my-8 rounded-xl border border-rule bg-panel p-4 shadow-card sm:p-6">
      <figcaption className="mb-1 flex items-center justify-between gap-3"><span className="text-[15px] font-semibold text-ink">Will the Fed cut its rate at the next meeting?</span><Chip>Example</Chip></figcaption>
      <MarketScale price={0.5} priceKind="price" ai={0.31} xLean={0.62} className="mt-4" />
    </figure>
  );
}
