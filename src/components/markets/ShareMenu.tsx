'use client';

import toast from 'react-hot-toast';
import { Link2, Share2 } from 'lucide-react';
import Menu from '@/components/ui/Menu';
import { useNetwork } from '@/components/network/NetworkProvider';
import { buildShareText, marketShareUrl, shareUrl } from './ShareOnX';

/** Share dropdown for a market: post on X (X's own compose window; nothing is posted for you) or copy the link. */
export default function ShareMenu(props: { marketId: string; question: string; aiPick: string | null; aiConfidence: number | null; marketYes: number | null }) {
  const { network } = useNetwork();
  const pageUrl = () => marketShareUrl(window.location.origin, props.marketId, network);
  return (
    <Menu
      label="Share this market"
      triggerClassName="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-rule bg-panel px-3.5 text-sm font-medium text-ink transition-colors hover:border-rule-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
      trigger={<><Share2 aria-hidden size={15} /> Share</>}
      items={[
        {
          label: 'Share on X',
          icon: <Share2 aria-hidden size={15} />,
          onSelect: () => window.open(shareUrl(buildShareText(props), pageUrl()), '_blank', 'noopener,noreferrer'),
        },
        {
          label: 'Copy link',
          icon: <Link2 aria-hidden size={15} />,
          onSelect: () => {
            navigator.clipboard.writeText(pageUrl()).then(() => toast.success('Link copied'), () => toast.error('Could not copy the link'));
          },
        },
      ]}
    />
  );
}
