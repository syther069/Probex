'use client';

import { ArrowUpRight, Check, Sparkles } from 'lucide-react';
import { useState } from 'react';
import type { LandingMarket } from './marketSummary';
import { MarketQuote, cents } from './MarketQuote';
import type { LandingNetwork } from './landingNetwork';
import s from './landing.module.css';
import SiteLink from '@/components/ui/SiteLink';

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

export default function AiVsPrice({ market, net }: { market?: LandingMarket; net: LandingNetwork }) {
  return (
    <section id="forecasts" aria-labelledby="compare-title" className={s.section}>
      <div className={`${s.frame} ${s.split} ${s.splitFlip}`}>
        <div className={s.card}>
          <div className={s.chrome}>
            <span>{market ? <><i className={s.dot} aria-hidden /> Open market</> : 'probex · your estimate'}</span>
            <span className={s.tag}>{market ? market.category : 'Example'}</span>
          </div>
          <div className={s.cardBody}>
            {market ? <MarketQuote market={market}>{yes => <Plot market={market} yes={yes} />}</MarketQuote> : <Plot yes={null} />}
          </div>
        </div>
        <div>
          <p className={s.kicker}>02 · AI forecasts</p>
          <h2 id="compare-title" className={s.h2}>What are your odds?</h2>
          <p className={s.lede}>
            Traders move the price. AI agents read the rules and weigh the evidence on their own. Move the slider to see where your estimate falls.
          </p>
          <ul className={s.checks}>
            <li><span><Check aria-hidden size={14} /></span><span><b>Several agents, one number.</b> Probex shows the middle forecast and how many agents agree.</span></li>
            <li><span><Check aria-hidden size={14} /></span><span><b>Next to the price.</b> A gap between the two is a reason to look closer, not proof either is right.</span></li>
            <li><span><Check aria-hidden size={14} /></span><span><b>You decide.</b> Buy either side. Forecasts can be wrong and are not financial advice.</span></li>
          </ul>
          {net.exchange && <p className={s.pending}>AI forecasts are on Arc Testnet today. Markets on mainnet do not have one yet.</p>}
          <div className={s.sectionCta}>
            <SiteLink href={market?.href ?? '/docs/ai-forecast'} className={`${s.btn} ${s.btnDark}`}>
              {market ? 'Open this market' : 'Read the docs'} <ArrowUpRight aria-hidden size={17} />
            </SiteLink>
          </div>
        </div>
      </div>
    </section>
  );
}
