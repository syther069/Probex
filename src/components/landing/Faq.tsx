import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { ACCOUNTS_ENABLED } from '@/lib/account/config';
import { activeArcNetworkId } from '@/lib/arc-network';

export default function Faq() {
  const testnet = activeArcNetworkId === 'testnet';
  const items: { q: string; a: ReactNode }[] = [
    testnet
      ? { q: 'Is this real money?', a: 'No. Probex runs on Arc Testnet with test USDC, which has no real value. Mainnet comes after the contracts are audited.' }
      : { q: 'What money does Probex use?', a: 'USDC on Arc. Network fees are paid in USDC too.' },
    { q: 'Where do the AI forecasts come from?', a: "Several AI agents, some using xAI's Grok, read the question and its sources and each give a chance of YES. Probex shows the middle answer and how many agents agree." },
    { q: 'Should I trade with the AI?', a: 'Only if you agree with it. Forecasts can be wrong and are not financial advice. The price shows what other traders think; the forecast is a second opinion.' },
    { q: 'How does a market settle?', a: 'After the close, a result is proposed from the source named in the rules and a dispute window runs. Then each winning share pays 1 USDC. If a market cannot be settled it is voided, and both YES and NO shares redeem at half value.' },
    { q: 'Can I sell before the market closes?', a: 'Yes. You can sell your shares back to the market at the current price until trading stops, shortly before the close.' },
    { q: 'What does a trade cost?', a: 'Arc network fees are paid in USDC and cost a fraction of a cent. The trade preview shows exactly what you pay and what you could get back before you confirm.' },
    ACCOUNTS_ENABLED
      ? { q: 'Do I need a crypto wallet?', a: 'No. Sign in with a passkey and Probex creates a smart account that you own. You can also connect an existing wallet.' }
      : { q: 'Which wallet do I need?', a: 'Any wallet that can connect to Arc. Probex never holds your keys or funds.' },
    { q: 'Where can I read more?', a: <>The <Link href="/docs" className="font-medium text-ink underline underline-offset-2">docs</Link> cover markets, forecasts and settlement in detail, and the <Link href="/guide" className="font-medium text-ink underline underline-offset-2">guide</Link> walks through a first trade.</> },
  ];
  return (
    <section aria-labelledby="faq-heading" className="border-t border-rule py-12 sm:py-16 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] lg:gap-16">
      <h2 id="faq-heading" className="text-2xl font-semibold tracking-tight text-ink">Questions</h2>
      <div className="mt-6 lg:mt-0">
        {items.map((item) => (
          <details key={item.q} className="group border-b border-rule first:border-t lg:first:border-t-0">
            <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 py-4 text-left text-base font-medium text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta [&::-webkit-details-marker]:hidden">
              {item.q}
              <ChevronDown aria-hidden className="h-4 w-4 shrink-0 text-ink-3 transition-transform duration-150 group-open:rotate-180" />
            </summary>
            <div className="max-w-reading pb-5 text-[15px] leading-relaxed text-ink-2">{item.a}</div>
          </details>
        ))}
      </div>
    </section>
  );
}
