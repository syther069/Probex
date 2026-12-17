'use client';

import Link from 'next/link';
import { ArrowUpRight, Sparkles } from 'lucide-react';
import { useState } from 'react';
import type { LandingMarket } from './marketSummary';
import { MarketQuote, cents } from './MarketQuote';
import s from './landing.module.css';

function Plot({ market, yes }: { market?: LandingMarket; yes: number | null }) {
  const [take, setTake] = useState<number | null>(null);
  const forecast = market?.aiYes;
  const ai = forecast == null ? null : Math.round(forecast * 100);
  const value = take ?? 50;
  const difference = ai === null ? null : value - ai;
  return (
    <div className={s.plot}>
      <h3>{market?.question ?? 'What chance would you give YES?'}</h3>
      <div className={s.legend}>
        {market && <span>Market YES <b>{cents(yes)}</b></span>}
        {ai !== null && <span className="text-ai"><Sparkles size={16} aria-hidden /> AI YES <b>{ai}%</b></span>}
      </div>
      <div className={s.ruler} aria-hidden>
        {yes !== null && <div style={{ width: yes * 100 + '%' }} />}
        {ai !== null && <i style={{ left: ai + '%' }} />}
        {take !== null && <strong style={{ left: value + '%' }} />}
      </div>
      <div className={s.ticks} aria-hidden>{[0, 25, 50, 75, 100].map(t => <span key={t}>{t}%</span>)}</div>
      <label className={s.estimate}>
        <span>Your estimate</span>
        <input type="range" min="0" max="100" value={value} aria-valuetext={value + '% YES'}
          onChange={event => setTake(Number(event.target.value))} />
        <output>{value}%</output>
      </label>
      <p className={s.note}>
        {take !== null ? difference === null ? 'Your estimate stays on this page. No order is placed.'
          : difference === 0 ? 'You match the AI forecast.'
          : 'You’re ' + Math.abs(difference) + (Math.abs(difference) === 1 ? ' point ' : ' points ') +
            (difference > 0 ? 'above' : 'below') + ' the AI forecast.'
          : market && ai !== null ? market.agreement ?? 'Move the slider to compare your estimate.'
          : 'Try the slider. A 60¢ YES price implies roughly a 60% chance.'}
      </p>
    </div>
  );
}

export default function AiVsPrice({ market }: { market?: LandingMarket }) {
  return (
    <section id="forecasts" className={s.compare} aria-labelledby="compare-title">
      <div className={s.frame + ' ' + s.split}>
        {market ? <MarketQuote market={market}>{yes => <Plot market={market} yes={yes} />}</MarketQuote> : <Plot yes={null} />}
        <div>
          <p className={s.label}>02 / AI forecasts</p>
          <h2 id="compare-title">What are your odds?</h2>
          <p className={s.description}>
            Traders move the price. AI agents read the rules and weigh the evidence independently.
            Move the slider to see where your estimate falls.
          </p>
          <p className={s.note}>Forecasts can be wrong. They’re not financial advice.</p>
          <Link href={market?.href ?? '/docs'} className={s.inline}>
            {market ? 'Open this market' : 'Read the docs'} <ArrowUpRight aria-hidden size={18} />
          </Link>
        </div>
      </div>
    </section>
  );
}
