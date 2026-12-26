import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { ACCOUNTS_ENABLED } from '@/lib/account/config';
import { activeArcNetworkId } from '@/lib/arc-network';
import s from './landing.module.css';
import SiteLink from '@/components/ui/SiteLink';

export default function Faq() {
  const testnet = activeArcNetworkId === 'testnet';
  const items: { q: string; a: ReactNode }[] = [
    testnet
      ? { q: 'Is this real money?', a: 'No. Probex runs on Arc Testnet with test USDC, which has no real value. Mainnet comes after the contracts are audited.' }
      : { q: 'What money does Probex use?', a: 'USDC on Arc. Network fees are paid in USDC too.' },
    { q: 'Where do the AI forecasts come from?', a: "Several AI agents, some using xAI's Grok, read the question and its sources and each give a chance of YES. Probex shows the middle answer and how many agents agree." },
    { q: 'Do I have to follow the AI forecast?', a: 'No. You can buy either side. Forecasts can be wrong and are not financial advice.' },
    { q: 'Can the AI decide who wins?', a: 'No. The forecast is an estimate. The market rules specify the source used to determine the outcome, and the proposed result can be challenged.' },
    { q: 'Can I sell before the market closes?', a: 'Yes. You can sell your shares back to the market at the current price until trading stops, shortly before the close.' },
    { q: 'What does a trade cost?', a: 'The trade preview shows the price and fees before you confirm. You also pay Arc network fees in USDC.' },
    ACCOUNTS_ENABLED
      ? { q: 'Do I need a crypto wallet?', a: 'No. Sign in with a passkey and Probex creates a smart account that you own. You can also connect an existing wallet.' }
      : { q: 'Which wallet do I need?', a: 'Any wallet that can connect to Arc. Probex never holds your keys or funds.' },
    { q: 'Where can I read more?', a: <>The <SiteLink href="/docs">docs</SiteLink> cover markets, forecasts and settlement in detail, and the <SiteLink href="/docs/first-trade">guide</SiteLink> walks through a first trade.</> },
  ];
  return (
    <section id="faq" aria-labelledby="faq-heading" className={s.section}>
      <div className={`${s.frame} ${s.split} ${s.faqSplit}`}>
        <div>
          <p className={s.kicker}>05 · Questions</p>
          <h2 id="faq-heading" className={s.h2}>Questions, answered plainly.</h2>
          <p className={s.lede}>Still unsure? The <SiteLink href="/docs/first-trade" className={s.inline}>first trade guide</SiteLink> walks through one step by step.</p>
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
