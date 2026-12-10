import type { ReactNode } from 'react';
import AskGrok from '@/components/markets/AskGrok';
import EvidencePack from '@/components/markets/EvidencePack';
import DetailSection from './DetailSection';

/** Research: Ask Grok and, once trading closes, the evidence pack. */
export default function ResearchSection({ children }: { children: ReactNode }) {
  return (
    <DetailSection id="research" title="Research" description="Ask Grok about the topic, with live posts on X and the web as sources.">
      {children}
    </DetailSection>
  );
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
