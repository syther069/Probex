import { ArrowDown, ArrowRight, Layers3 } from 'lucide-react';
import Button from '@/components/ui/Button';
import { activeArcNetworkId } from '@/lib/arc-network';
import type { LandingMarket } from './marketSummary';
import { MarketTicket } from './MarketTicket';
import s from './landing.module.css';

export default function Hero({ markets }: { markets: LandingMarket[] }) {
  return (
    <section className={s.hero} aria-labelledby="landing-title">
      <div aria-hidden className={s.range} />
      <div className={s.frame + ' ' + s.intro}>
        <div className={s.copy}>
          <p className={s.label}><Layers3 size={17} aria-hidden /> Built on Arc</p>
          <h1 id="landing-title">Trade your take.</h1>
          <p className={s.lede}>
            Discover prediction markets from debates on X. Compare AI forecasts with live prices, then trade YES or NO in {activeArcNetworkId === 'testnet' ? 'test USDC' : 'USDC'}.
          </p>
          <div className={s.actions}>
            <Button href="/markets" size="lg">Open markets <ArrowRight aria-hidden size={18} /></Button>
            <Button href="#how-it-works" variant="secondary" size="lg">How it works <ArrowDown aria-hidden size={17} /></Button>
          </div>
        </div>
        <MarketTicket markets={markets} />
      </div>
    </section>
  );
}
