import { ArrowDown, ArrowRight, CircleDollarSign, Scale, Sparkles, Wallet } from 'lucide-react';
import Link from 'next/link';
import type { LandingNetwork } from './landingNetwork';
import type { LandingMarket } from './marketSummary';
import { MarketTicket } from './MarketTicket';
import s from './landing.module.css';

export default function Hero({ markets, net }: { markets: LandingMarket[]; net: LandingNetwork }) {
  const { currency, exchange } = net;
  const lead = markets[0];
  return (
    <section className={`${s.panel} ${s.hero}`} aria-labelledby="landing-title">
      <div aria-hidden className={s.range} />
      <div className={`${s.frame} ${s.intro}`}>
        <div className={s.reveal}>
          <p className={s.eyebrow}><i aria-hidden /> Built on Arc{net.testnet ? ' · test USDC, no real value' : ` · ${currency === 'USDC' ? 'real USDC' : currency}`}</p>
          <h1 id="landing-title">Trade your take.</h1>
          <p className={s.lede}>
            {exchange
              ? <>Prediction markets on real questions. Choose your price and buy YES or NO in {currency} from somebody who sees it differently. Every market settles on {net.name}.</>
              : <>Prediction markets drawn from debates on X. See an AI forecast next to the live price, then buy YES or NO in {currency}. Every market settles on {net.name}.</>}
          </p>
          <div className={s.actions}>
            <Link href="/markets" className={`${s.btn} ${s.btnMint}`}>Open markets <ArrowRight aria-hidden size={18} /></Link>
            <a href="#how-it-works" className={`${s.btn} ${s.btnGhost}`}>How it works <ArrowDown aria-hidden size={17} /></a>
          </div>
          <p className={s.trust}>
            <span><Scale aria-hidden size={15} /> Settles from a named source</span>
            {exchange
              ? <span><Wallet aria-hidden size={15} /> USDC stays in your wallet until a match</span>
              : <span><Sparkles aria-hidden size={15} /> Forecasts from several AI agents</span>}
            <span><CircleDollarSign aria-hidden size={15} /> Paid in {currency}</span>
          </p>
        </div>
        <div className={`${s.stage} ${s.reveal}`}>
          <MarketTicket markets={markets} net={net} />
          {lead?.aiYes != null && (
            <div className={`${s.float} ${s.floatAi}`} aria-hidden>
              <span className={`${s.iconTile} ${s.iconTileAi}`}><Sparkles size={17} /></span>
              <div>
                <strong className="text-ai">AI says {Math.round(lead.aiYes * 100)}% YES</strong>
                <p>{lead.agreement ?? 'A forecast, not a promise.'}</p>
              </div>
            </div>
          )}
          <div className={`${s.float} ${s.floatSettle}`}>
            <span className={s.iconTile}><Scale size={17} aria-hidden /></span>
            <div>
              <strong>Settled from the rules</strong>
              <p>The result comes from the source named in the market, and anyone can challenge it.</p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
