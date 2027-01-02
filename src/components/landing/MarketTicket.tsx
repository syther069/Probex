'use client';

import { useState, type ReactNode } from 'react';
import { ArrowUpRight, ChevronLeft, ChevronRight, Clock3, Sparkles, TrendingDown, TrendingUp } from 'lucide-react';
import Link from 'next/link';
import type { LandingNetwork } from './landingNetwork';
import type { LandingMarket } from './marketSummary';
import { cents, MarketQuote } from './MarketQuote';
import s from './landing.module.css';
import SiteLink from '@/components/ui/SiteLink';

function Sides({ yes }: { yes: number | null }) {
  return (
    <div className={s.sides}>
      <span><TrendingUp aria-hidden size={18} /> YES <b key={yes}>{cents(yes)}</b></span>
      <span><TrendingDown aria-hidden size={18} /> NO <b key={yes}>{cents(yes === null ? null : 1 - yes)}</b></span>
    </div>
  );
}

function Stub({ children, href, action }: { children: ReactNode; href: string; action: string }) {
  return (
    <div className={s.stub}>
      <span>{children}</span>
      <SiteLink href={href}>{action} <ArrowUpRight size={16} aria-hidden /></SiteLink>
    </div>
  );
}

function Chrome({ children, tag }: { children: ReactNode; tag: string }) {
  return <div className={s.chrome}><span>{children}</span><span className={s.tag}>{tag}</span></div>;
}

function Example({ net }: { net: LandingNetwork }) {
  const [price, setPrice] = useState(60);
  const { currency } = net; const token = net.exchange ? 'token' : 'share';
  return (
    <>
      <Chrome tag="Practice only">probex · pricing example</Chrome>
      <div className={s.body}>
        <p className={s.label}>Pricing example</p>
        <h2>What does a YES {token} cost?</h2>
        <Sides yes={price / 100} />
        <input aria-label="Example YES price in cents" type="range" min="1" max="99" value={price}
          onChange={event => setPrice(Number(event.target.value))} />
        <p className={s.note}>Pay {(price / 100).toFixed(2)} {currency} before fees. A YES result pays 1 {currency} per {token}. A NO result pays zero.</p>
      </div>
      <Stub href={net.guide} action="Read guide">No live quote</Stub>
    </>
  );
}

function LiveTicket({ markets, net }: { markets: LandingMarket[]; net: LandingNetwork }) {
  const [index, setIndex] = useState(0);
  const market = markets[index % markets.length];
  // An order book without a price is not at 50%. A pool is only being read.
  /** Without a price: nothing on mainnet, where half and half would look like one. */
  const none = net.exchange ? 0 : 50;
  const move = (step: number) => setIndex(i => (i + step + markets.length) % markets.length);
  return (
    <>
      <Chrome tag={market.category}><i className={s.dot} aria-hidden /> Live market</Chrome>
      <div className={s.body}>
        {markets.length > 1 && (
          <div className={`${s.pager} ${s.pagerFloat}`}>
            <button type="button" aria-label="Previous market" onClick={() => move(-1)}><ChevronLeft size={16} /></button>
            <button type="button" aria-label="Next market" onClick={() => move(1)}><ChevronRight size={16} /></button>
          </div>
        )}
        <div aria-live="polite" aria-atomic="true">
          <h2 key={market.id}><Link href={market.href}>{market.question}</Link></h2>
        </div>
        <MarketQuote market={market}>
          {(yes, loading) => (
            <>
              <Sides yes={yes} />
              <div aria-hidden className={s.track}>
                <div style={{ transform: `translateX(calc(${(yes === null ? none : Math.round(yes * 100)) - 100}% - 2px))` }} />
                <div style={{ transform: `translateX(calc(${100 - (yes === null ? none : Math.round((1 - yes) * 100))}% + 2px))` }} />
              </div>
              <div className={s.forecast}>
                {market.aiYes === null
                  ? <span>AI forecast unavailable</span>
                  : <span className="text-ai"><Sparkles size={15} aria-hidden /> AI forecast <b>{Math.round(market.aiYes * 100)}% YES</b></span>}
                <span>{yes === null ? loading ? 'Loading…' : net.exchange ? 'No price yet' : 'No quote' : net.currency}</span>
              </div>
            </>
          )}
        </MarketQuote>
      </div>
      <Stub href={market.href} action="View market"><Clock3 size={14} aria-hidden /> Ends {market.closes}</Stub>
    </>
  );
}

export function MarketTicket({ markets, net }: { markets: LandingMarket[]; net: LandingNetwork }) {
  return (
    <article className={s.ticket}>
      {markets.length ? <LiveTicket markets={markets} net={net} /> : <Example net={net} />}
    </article>
  );
}
