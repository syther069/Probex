import Link from 'next/link';
import { ArrowUpRight, Blocks, ChevronDown } from 'lucide-react';
import { activeArcNetwork, activeArcNetworkId } from '@/lib/arc-network';
import type { LandingMarket } from './marketSummary';
import s from './landing.module.css';

function duration(seconds: number) {
  if (seconds % 3600 === 0) return seconds / 3600 + ' h';
  if (seconds % 60 === 0) return seconds / 60 + ' min';
  return seconds + ' s';
}

export default function Settlement({ market }: { market?: LandingMarket }) {
  const currency = activeArcNetworkId === 'testnet' ? 'test USDC' : 'USDC';
  const contract = market?.contract;
  return (
    <section id="settlement" aria-labelledby="settlement-heading" className={s.settlement}>
      <div className={s.frame + ' ' + s.split}>
        <div>
          <p className={s.label}>03 / Settlement</p>
          <h2 id="settlement-heading">Who decides the outcome?</h2>
          <p className={s.description}>
            A proposer checks the source named in the market rules and submits a result.
            Anyone can challenge it during the dispute window, which may require a bond.
            An arbiter decides disputed outcomes. Once the result is final, winning shares can be redeemed on Arc.
          </p>
          <Link href={market?.href ?? '/docs'} className={s.inline}>
            {market ? 'Read the market rules' : 'Read the docs'} <ArrowUpRight size={18} aria-hidden />
          </Link>
        </div>
        <div className={s.terms}>
          <div className={s.label}><Blocks aria-hidden size={18} /> {activeArcNetwork.name}</div>
          <h3>{market?.question ?? 'How a YES or NO share settles'}</h3>
          <dl>
            {market && <div><dt>Market deadline</dt><dd>{market.closes}</dd></div>}
            {!!market?.liveness && <div><dt>Dispute window</dt><dd>{duration(market.liveness)}</dd></div>}
            <div><dt>Winning share</dt><dd>1 {currency}</dd></div>
            <div><dt>Losing share</dt><dd>0 {currency}</dd></div>
          </dl>
          <p className={s.note}>If the market is voided, either share redeems for 0.50 {currency}.</p>
          {contract && (
            <details className={s.contract}>
              <summary>
                Market contract <code>{contract.slice(0, 6)}…{contract.slice(-4)}</code>
                <ChevronDown size={17} aria-hidden />
              </summary>
              <div>
                <code>{contract}</code>
                <a href={activeArcNetwork.explorer + '/address/' + contract} target="_blank" rel="noreferrer">
                  View on Arc explorer <ArrowUpRight aria-hidden size={16} />
                </a>
              </div>
            </details>
          )}
        </div>
      </div>
    </section>
  );
}
