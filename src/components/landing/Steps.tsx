import { Coins, LayoutGrid, Sparkles, Tag } from 'lucide-react';
import type { LandingNetwork } from './landingNetwork';
import s from './landing.module.css';

export default function Steps({ net }: { net: LandingNetwork }) {
  const { currency } = net;
  const steps = net.exchange ? [
    { icon: LayoutGrid, title: 'Pick a question', text: 'Every market is a YES or NO question with a deadline and the source that settles it.' },
    { icon: Tag, title: 'Choose your price', text: 'See the market price next to the AI forecast. Then take the best order that waits, or name your own price.' },
    { icon: Coins, title: 'Get matched, then paid', text: `When somebody takes the other side, you both have your tokens. A winning token pays 1 ${currency}, sent to your wallet by itself.` },
  ] : [
    { icon: LayoutGrid, title: 'Pick a question', text: 'Every market is a YES or NO question with a deadline and the source that settles it.' },
    { icon: Sparkles, title: 'Compare the AI', text: 'See the market price next to the AI forecast and how many agents agree. Then decide for yourself.' },
    { icon: Coins, title: 'Buy, then redeem', text: `Buy YES or NO in ${currency}. Sell any time before trading stops, or redeem 1 ${currency} per winning share.` },
  ];
  return (
    <section aria-labelledby="steps-title" className={`${s.section} ${s.band}`}>
      <div className={s.frame}>
        <div className={s.stepsHead}>
          <p className={s.kicker}>How a trade works</p>
          <h2 id="steps-title" className={s.h2}>{net.exchange ? 'Three steps, with somebody on the other side.' : 'Three steps, about a minute.'}</h2>
          <p className={s.lede}>
            {net.exchange ? 'You trade with other people, not with a pool. An order can wait until somebody takes it, and you can cancel it while it waits.'
              : <>No order book to learn. The price of a YES share is the market&rsquo;s chance of YES, in cents.</>}
          </p>
        </div>
        <ol className={s.steps}>
          {steps.map(({ icon: Icon, title, text }, i) => (
            <li key={title} className={s.step}>
              <div className={s.stepTop}>
                <span className={s.iconTile}><Icon aria-hidden size={18} /></span>
                <span className={s.stepNo}>{String(i + 1).padStart(2, '0')}</span>
              </div>
              <h3>{title}</h3>
              <p>{text}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
