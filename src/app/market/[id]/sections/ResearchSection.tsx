import type { ReactNode } from 'react';
import AskGrok from '@/components/markets/AskGrok';
import EvidencePack from '@/components/markets/EvidencePack';

/** Research: Ask Grok (its card carries the one heading) and, once trading closes, the evidence pack. */
export default function ResearchSection({ children }: { children: ReactNode }) {
  return <section id="research" aria-label="Research" className="scroll-mt-20 space-y-4">{children}</section>;
}

/**
 * The research area of a market page. With Ask Grok off there is no Research heading that advertises it:
 * a closed market shows only the evidence pack, which has its own heading and renders nothing without evidence.
 */
export function MarketResearch({ askGrok, isOpen, marketId, yesPrice }: { askGrok: boolean; isOpen: boolean; marketId: string; yesPrice: number | null }) {
  const evidence = isOpen ? null : <EvidencePack marketId={marketId} />;
  if (!askGrok) return evidence;
  return (
    <ResearchSection>
      <AskGrok marketId={marketId} yesPrice={yesPrice} />
      {evidence}
    </ResearchSection>
  );
}
