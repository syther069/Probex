import { GAS_RESERVE_USDC } from '@/lib/account/reserve';
import { MAINNET_LIMITS_USDC, MAINNET_MOST_USDC } from '@/lib/networks';
import { SLIPPAGE_LABEL } from '@/lib/v2-trade-ui';
import type { LandingNetwork } from './landingNetwork';
import s from './landing.module.css';

export default function Costs({ net }: { net: LandingNetwork }) {
  const { currency } = net;
  const { order, market, total } = MAINNET_LIMITS_USDC;
  const rows = net.exchange ? [
    { name: 'Trading fee', detail: 'Paid by the newer order of a match. An order that waits and is taken pays none. You see it before you sign.', value: 'In the preview' },
    { name: 'Arc network fee', detail: `Signing an order is free. Letting the exchange use your ${currency} is one small transaction, before your first buy or a larger one.`, value: `In ${currency}` },
    { name: 'One order', detail: 'The smallest buy is 0.10 USDC. The contract refuses a larger order.', value: `Up to ${order} ${currency}` },
    { name: 'One market', detail: 'All bets in it together. When it is full, you can still trade with somebody who sells.', value: `Up to ${market} ${currency}` },
    { name: 'All markets together', detail: `The most this contract can hold in bets for now. Raising it takes 2 days, and it can never go above ${MAINNET_MOST_USDC.total.toLocaleString('en-US')} ${currency}.`, value: `Up to ${total} ${currency}` },
    { name: 'Cancelled market', detail: 'If a market cannot be settled, every YES and NO token pays half. That can be less than you paid.', value: `0.50 ${currency}` },
  ] : [
    { name: 'Trading fee', detail: 'Set per market and shown in the trade preview before you confirm.', value: 'In the preview' },
    { name: 'Arc network fee', detail: `Paid in ${currency}. Arc uses USDC for gas, so there is no other token to hold.`, value: `In ${currency}` },
    { name: 'Price protection', detail: 'The trade stops if the price moves further than this between your quote and your confirmation.', value: SLIPPAGE_LABEL },
    ...(net.accounts ? [{ name: 'Account reserve', detail: 'Kept in your Probex account so it can always pay its own network fee.', value: `${Number(GAS_RESERVE_USDC) / 1e6} ${currency}` }] : []),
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
          {net.exchange && (
            <p className={s.pending}>
              This contract is new. No outside firm has audited it, and a bug in it can lose your money. That is why its limits are so low. Only use what you can afford to lose.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
