import { ACCOUNTS_ENABLED } from '@/lib/account/config';
import { GAS_RESERVE_USDC } from '@/lib/account/reserve';
import { activeArcNetwork, activeArcNetworkId } from '@/lib/arc-network';
import { SLIPPAGE_LABEL } from '@/lib/v2-trade-ui';
import s from './landing.module.css';

export default function Costs() {
  const testnet = activeArcNetworkId === 'testnet';
  const currency = testnet ? 'test USDC' : 'USDC';
  const rows = [
    { name: 'Trading fee', detail: 'Set per market and shown in the trade preview before you confirm.', value: 'In the preview' },
    { name: 'Arc network fee', detail: `Paid in ${currency}. Arc uses USDC for gas, so there is no other token to hold.`, value: `In ${currency}` },
    { name: 'Price protection', detail: 'The trade stops if the price moves further than this between your quote and your confirmation.', value: SLIPPAGE_LABEL },
    ...(ACCOUNTS_ENABLED ? [{ name: 'Account reserve', detail: 'Kept in your Probex account so it can always pay its own network fee.', value: `${Number(GAS_RESERVE_USDC) / 1e6} ${currency}` }] : []),
    { name: 'Voided market', detail: 'If a market cannot be settled, both YES and NO shares redeem at half value.', value: `0.50 ${currency}` },
  ];
  return (
    <section aria-labelledby="costs-title" className={`${s.section} ${s.band}`}>
      <div className={`${s.frame} ${s.split}`}>
        <div>
          <p className={s.kicker}>04 · Costs and limits</p>
          <h2 id="costs-title" className={s.h2}>What a trade costs.</h2>
          <p className={s.lede}>
            You see the price, the fee and the least you will get before you confirm. Nothing is charged for browsing, comparing or signing in.
          </p>
        </div>
        <div>
          <dl className={`${s.card} ${s.table}`}>
            {rows.map((r) => (
              <div key={r.name}><dt>{r.name}<small>{r.detail}</small></dt><dd>{r.value}</dd></div>
            ))}
          </dl>
          {testnet && (
            <p className={s.pending}>
              Not live yet: real-money trading. Probex runs on {activeArcNetwork.name} with test USDC, and mainnet comes after the contracts are audited.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
