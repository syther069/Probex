'use client';

import React from 'react';
import { Share2 } from 'lucide-react';
import { useNetwork } from '@/components/network/NetworkProvider';
import type { NetworkId } from '@/lib/networks';
import { withNetwork } from '@/lib/network-selection';

/**
 * Builds the prefilled X post. Plain facts only: the question, the AI's pick, and the market price.
 * Nothing is posted on the user's behalf; X's own compose window opens and they decide.
 */
export function buildShareText(input: { question: string; aiPick: string | null; aiConfidence: number | null; marketYes: number | null }): string {
  const parts = [input.question];
  const facts: string[] = [];
  if (input.aiPick) facts.push(`Probex AI picks ${input.aiPick}${input.aiConfidence !== null ? ` (${Math.round(input.aiConfidence)}% confidence)` : ''}`);
  if (input.marketYes !== null) facts.push(`market prices ${Math.round(input.marketYes * 100)}% YES`);
  if (facts.length) parts.push(`${facts.join(', ')}.`);
  parts.push('Follow or fade the AI on Arc:');
  return parts.join('\n\n').slice(0, 250);
}

/** The market page link, with `?network=` so it opens on the network it was shared from (mainnet plan 5.2). */
export function marketShareUrl(origin: string, marketId: string, network: NetworkId): string {
  return withNetwork(`${origin}/market/${encodeURIComponent(marketId)}`, network);
}

export function shareUrl(text: string, url: string): string {
  return `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;
}

export default function ShareOnX(props: { marketId: string; question: string; aiPick: string | null; aiConfidence: number | null; marketYes: number | null }) {
  const { network } = useNetwork();
  const onShare = () => {
    const pageUrl = marketShareUrl(window.location.origin, props.marketId, network);
    window.open(shareUrl(buildShareText(props), pageUrl), '_blank', 'noopener,noreferrer');
  };
  return <button type="button" onClick={onShare}
    className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-rule bg-panel px-4 text-sm font-semibold text-ink hover:border-rule-strong">
    <Share2 size={15} /> Share on X
  </button>;
}
