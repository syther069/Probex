import { SLIPPAGE_LABEL } from '@/lib/v2-trade-ui';
import type { LandingNetwork } from './landingNetwork';
import s from './landing.module.css';

/** Facts read from how Probex is built, plus the live count of open markets: null when it could not be read. No usage figures. */
export default function Facts({ openMarkets, net }: { openMarkets: number | null; net: LandingNetwork }) {
  const { currency, exchange } = net;
  const facts = [
    openMarkets === null ? { value: '–', text: 'open markets could not be read right now' }
      : { value: String(openMarkets), text: openMarkets === 1 ? 'market open for trading right now' : 'markets open for trading right now' },
    { value: '1.00', text: `${currency} paid for each winning ${exchange ? 'token' : 'share'} once the result is final` },
    exchange ? { value: '0', text: 'price changes after you sign. You never pay more than the price of your order, plus the fee.' }
      : { value: SLIPPAGE_LABEL, text: 'the most the price may move between your quote and your trade' },
    exchange ? { value: '0', text: 'keys Probex holds. After a match the USDC is in the contract, not with us.' } : { value: '0', text: net.accounts ? 'keys or funds Probex holds. Your account is yours.' : 'keys or funds Probex holds. Your wallet stays yours.' },
  ];
  return (
    <section aria-label="Probex in numbers" className={s.facts}>
      <div className={s.frame}>
        <dl>
          {facts.map((f) => (
            <div key={f.text}><dt>{f.value}</dt><dd>{f.text}</dd></div>
          ))}
        </dl>
        <p className={s.note}>
          Facts about how Probex is built, read from its contracts and code. Prices and payouts are in {currency}. {exchange ? <>These markets are on {net.name}.</> : <>Probex runs on {net.name} and doesn&rsquo;t publish usage figures.</>}
        </p>
      </div>
    </section>
  );
}
