import { activeArcNetwork, activeArcNetworkId } from '@/lib/arc-network';
import { ACCOUNTS_ENABLED } from '@/lib/account/config';
import { SLIPPAGE_LABEL } from '@/lib/v2-trade-ui';
import s from './landing.module.css';

/** Facts read from how Probex is built, plus the live count of open markets. No usage figures. */
export default function Facts({ openMarkets }: { openMarkets: number }) {
  const currency = activeArcNetworkId === 'testnet' ? 'test USDC' : 'USDC';
  const facts = [
    { value: String(openMarkets), text: openMarkets === 1 ? 'market open for trading right now' : 'markets open for trading right now' },
    { value: '1.00', text: `${currency} paid for each winning share once the result is final` },
    { value: SLIPPAGE_LABEL, text: 'the most the price may move between your quote and your trade' },
    { value: '0', text: ACCOUNTS_ENABLED ? 'keys or funds Probex holds. Your account is yours.' : 'keys or funds Probex holds. Your wallet stays yours.' },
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
          Facts about how Probex is built, read from its contracts and code. Prices and payouts are in {currency}. Probex runs on {activeArcNetwork.name} and doesn&rsquo;t publish usage figures.
        </p>
      </div>
    </section>
  );
}
