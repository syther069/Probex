'use client';

import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import type { LandingMarket } from './marketSummary';
import { cents, MarketQuote } from './MarketQuote';
import s from './landing.module.css';

export default function LiveMarketsStrip({ markets }: { markets: LandingMarket[] }) {
  if (markets.length === 1 && markets[0].aiYes !== null) {
    const market = markets[0];
    const forecast = Math.round(markets[0].aiYes * 100);
    return (
      <section className={s.strip} aria-label="Featured market comparison">
        <div className={s.frame + ' ' + s.snapshot}>
          <h2 className={s.label}><i className={s.dot} /> Live market</h2>
          <MarketQuote market={market}>
            {yes => (
              <dl>
                <div><dt>YES price</dt><dd>{cents(yes)}</dd></div>
                <div><dt>AI forecast</dt><dd>{forecast}%</dd></div>
                <div><dt>Gap</dt><dd>{yes === null ? '—' : Math.abs(Math.round(yes * 100) - forecast) + ' pts'}</dd></div>
              </dl>
            )}
          </MarketQuote>
          <a href="#forecasts" className={s.inline}>Compare odds <ArrowRight aria-hidden size={16} /></a>
        </div>
      </section>
    );
  }
  return (
    <section className={s.strip} aria-labelledby="strip-title">
      <div className={s.frame}>
        <h2 id="strip-title" className={s.label}>{markets.length > 0 && <i className={s.dot} />} {markets.length ? 'Live markets' : 'Markets'}</h2>
        {markets.length ? (
          <ul>
            {markets.map(m => (
              <li key={m.id}>
                <Link href={m.href}>
                  <span>{m.question}</span>
                  <MarketQuote market={m}>
                    {yes => <b>{yes === null ? m.category : 'YES ' + cents(yes)}</b>}
                  </MarketQuote>
                </Link>
              </li>
            ))}
          </ul>
        ) : <p>Check the market list for the latest openings.</p>}
        <Link href="/markets" className={s.inline}>All markets <ArrowRight aria-hidden size={16} /></Link>
      </div>
    </section>
  );
}
