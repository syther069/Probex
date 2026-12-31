import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { MAINNET_LIMITS_USDC } from '@/lib/networks';
import type { LandingNetwork } from './landingNetwork';
import s from './landing.module.css';
import SiteLink from '@/components/ui/SiteLink';

type Item = { q: string; a: ReactNode };

const AI_SOURCE: Item = { q: 'Where do the AI forecasts come from?', a: "Several AI agents, some using xAI's Grok, read the question and its sources and each give a chance of YES. Probex shows the middle answer and how many agents agree." };

function onMainnet({ currency, guide }: LandingNetwork): Item[] {
  const { order, market, total } = MAINNET_LIMITS_USDC;
  return [
    { q: 'Is this real money?', a: `Yes. Markets on Arc mainnet use ${currency === 'USDC' ? 'real USDC' : currency}, and you can lose all of it. To try Probex without real money, switch to testnet with the button above.` },
    { q: 'Has the contract been audited?', a: `No. No outside firm has audited it. It is new, and a bug can lose your money. So it can hold very little: ${order} USDC for one order, ${market} USDC in one market and ${total} USDC in all markets together.` },
    { q: 'Who is on the other side of my trade?', a: 'Another person. Your order is matched with an order that waits. If nobody takes the other side, it waits, and your USDC stays in your wallet.' },
    { q: 'Can I sell before the market closes?', a: 'Yes, if somebody wants to buy at your price. Nobody promises that there is a buyer.' },
    { q: 'What does a trade cost?', a: 'You see the price and the highest fee before you sign. Arc network fees are paid in USDC too.' },
    { q: 'Who decides the result?', a: 'Our team reads the source named in the market and proposes the result. Anyone can dispute it for at least 24 hours. Today our team also decides disputes, so this is not a decentralized oracle.' },
    AI_SOURCE,
    { q: 'Do I have to follow the AI forecast?', a: 'No. You can buy either side. Forecasts can be wrong and are not financial advice.' },
    { q: 'Can the AI decide who wins?', a: 'No. The forecast is an estimate. Only the source named in the market’s rules decides, and anyone can dispute the proposed result.' },
    { q: 'Which wallet do I need?', a: 'Any wallet that can connect to Arc, such as MetaMask or Rabby. Probex passkey accounts work on Arc Testnet only.' },
    { q: 'Where can I read more?', a: <><SiteLink href={guide}>Trading on Arc mainnet</SiteLink> explains orders, results, limits and risks.</> },
  ];
}

function onTestnet({ accounts }: LandingNetwork): Item[] {
  return [
    { q: 'Is this real money?', a: 'No. This is Arc Testnet with test USDC, which has no real value.' },
    AI_SOURCE,
    { q: 'Do I have to follow the AI forecast?', a: 'No. You can buy either side. Forecasts can be wrong and are not financial advice.' },
    { q: 'Can the AI decide who wins?', a: 'No. The forecast is an estimate. The market rules specify the source used to determine the outcome, and the proposed result can be challenged.' },
    { q: 'Can I sell before the market closes?', a: 'Yes. You can sell your shares back to the market at the current price until trading stops, shortly before the close.' },
    { q: 'What does a trade cost?', a: 'The trade preview shows the price and fees before you confirm. You also pay Arc network fees in USDC.' },
    accounts
      ? { q: 'Do I need a crypto wallet?', a: 'No. Sign in with a passkey and Probex creates a smart account that you own. You can also connect an existing wallet.' }
      : { q: 'Which wallet do I need?', a: 'Any wallet that can connect to Arc. Probex never holds your keys or funds.' },
    { q: 'Where can I read more?', a: <>The <SiteLink href="/docs">docs</SiteLink> cover markets, forecasts and settlement in detail, and the <SiteLink href="/docs/first-trade">guide</SiteLink> walks through a first trade.</> },
  ];
}

export default function Faq({ net }: { net: LandingNetwork }) {
  const items = net.exchange ? onMainnet(net) : onTestnet(net);
  return (
    <section id="faq" aria-labelledby="faq-heading" className={s.section}>
      <div className={`${s.frame} ${s.split} ${s.faqSplit}`}>
        <div>
          <p className={s.kicker}>05 · Questions</p>
          <h2 id="faq-heading" className={s.h2}>Questions, answered plainly.</h2>
          <p className={s.lede}>Still unsure? {net.exchange
              ? <>Read <SiteLink href={net.guide} className={s.inline}>Trading on Arc mainnet</SiteLink> before you risk anything.</>
              : <>The <SiteLink href={net.guide} className={s.inline}>first trade guide</SiteLink> walks through one step by step.</>}</p>
        </div>
        <div className={`${s.card} ${s.faq}`}>
          {items.map((item) => (
            <details key={item.q}>
              <summary>{item.q}<ChevronDown aria-hidden size={18} /></summary>
              <div>{item.a}</div>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
