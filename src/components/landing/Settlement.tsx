import { ArrowUpRight, Blocks, CheckCircle2, ChevronDown, Clock3, FileSearch } from 'lucide-react';
import type { LandingNetwork } from './landingNetwork';
import type { LandingMarket } from './marketSummary';
import s from './landing.module.css';
import SiteLink from '@/components/ui/SiteLink';

function duration(seconds: number) {
  if (seconds % 3600 === 0) return seconds / 3600 + ' h';
  if (seconds % 60 === 0) return seconds / 60 + ' min';
  return seconds + ' s';
}

export default function Settlement({ market, net }: { market?: LandingMarket; net: LandingNetwork }) {
  const { currency, exchange } = net; const token = exchange ? 'token' : 'share';
  const contract = market?.contract;
  const window = market?.liveness ? duration(market.liveness) : null;
  return (
    <section id="settlement" aria-labelledby="settlement-heading" className={`${s.panel} ${s.settle}`}>
      <div className={`${s.frame} ${s.split}`}>
        <div>
          <p className={s.kicker}>03 · Settlement</p>
          <h2 id="settlement-heading" className={s.h2}>Who decides the outcome?</h2>
          <p className={s.lede}>
            {exchange
              ? 'Not the AI. The market rules name a source. Our team reads it and proposes the result, anyone can dispute it, and an arbiter decides disputes. Today the arbiter is our team too, with other keys.'
              : 'Not the AI, and not Probex alone. The market rules name a source. A proposer reads it, anyone can challenge the result, and an arbiter decides disputes.'}
          </p>
          <div className={s.rows}>
            <div className={s.row}>
              <span className={s.iconTile}><FileSearch aria-hidden size={17} /></span>
              <div><strong>Proposed <span className={`${s.chip} ${s.chipInfo}`}>Step 1</span></strong><p>A proposer checks the source named in the rules and submits YES or NO.</p></div>
            </div>
            <div className={s.row}>
              <span className={s.iconTile}><Clock3 aria-hidden size={17} /></span>
              <div><strong>Open to challenge <span className={`${s.chip} ${s.chipWait}`}>{window ? window + ' window' : 'Dispute window'}</span></strong><p>Anyone can dispute the result during the window, which may require a bond. An arbiter decides.</p></div>
            </div>
            <div className={s.row}>
              <span className={s.iconTile}><CheckCircle2 aria-hidden size={17} /></span>
              <div><strong>Final <span className={`${s.chip} ${s.chipOk}`}>{exchange ? 'Paid' : 'Redeem'}</span></strong><p>{exchange ? <>Every winning token pays 1 {currency}, sent to your wallet by itself. Losing tokens pay nothing.</> : <>Winning shares redeem for 1 {currency} each on Arc. Losing shares pay nothing.</>}</p></div>
            </div>
          </div>
        </div>
        <div className={s.terms}>
          <div className={s.label}><Blocks aria-hidden size={16} /> {net.name}</div>
          <h3>{market?.question ?? 'How a YES or NO ' + token + ' settles'}</h3>
          <dl>
            {market && <div><dt>Market deadline</dt><dd>{market.closes}</dd></div>}
            {window && <div><dt>Dispute window</dt><dd>{window}</dd></div>}
            <div><dt>Winning {token}</dt><dd>1 {currency}</dd></div>
            <div><dt>Losing {token}</dt><dd>0 {currency}</dd></div>
            <div><dt>{exchange ? 'Cancelled' : 'Voided'} market</dt><dd>0.50 {currency} a {token}</dd></div>
          </dl>
          {contract && (
            <details className={s.contract}>
              <summary>
                Market contract <code>{contract.slice(0, 6)}…{contract.slice(-4)}</code>
                <ChevronDown size={16} aria-hidden />
              </summary>
              <div>
                <code>{contract}</code>
                <a href={net.explorer + '/address/' + contract} target="_blank" rel="noreferrer">
                  View on Arc explorer <ArrowUpRight aria-hidden size={15} />
                </a>
              </div>
            </details>
          )}
          <SiteLink href={market?.href ?? '/docs/settlement'} className={`${s.inline} ${s.termsLink}`}>
            {market ? 'Read the market rules' : 'Read the docs'} <ArrowUpRight size={16} aria-hidden />
          </SiteLink>
        </div>
      </div>
    </section>
  );
}
