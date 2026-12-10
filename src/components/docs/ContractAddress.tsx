'use client';

import { useState } from 'react';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { activeArcNetwork } from '@/lib/arc-network';

export default function ContractAddress({ label, address }: { label: string; address: string }) {
  const [copied, setCopied] = useState(false);
  const explorerUrl = `${activeArcNetwork.explorer}/address/${address}`;

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback
    }
  }

  return (
    <div className="my-5 rounded-xl border border-rule bg-panel p-4">
      <div className="mb-2 flex items-center justify-between">
        <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-2">
          {label}
        </span>
        <span className="font-mono text-[10px] uppercase text-ink">{activeArcNetwork.name}</span>
      </div>

      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1 overflow-x-auto rounded bg-page px-3 py-2 border border-rule custom-scrollbar">
          <code className="whitespace-nowrap font-mono text-xs text-ink">
            {address}
          </code>
        </div>

        <button
          type="button"
          onClick={copyAddress}
          className="rounded-lg border border-rule bg-page p-2 text-ink-2 hover:border-rule-strong hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink shrink-0 transition-colors"
          aria-label={`Copy ${label} address`}
          title="Copy address"
        >
          {copied ? <Check className="h-4 w-4 text-ink" /> : <Copy className="h-4 w-4" />}
        </button>

        <a
          href={explorerUrl}
          target="_blank"
          rel="noreferrer"
          className="rounded-lg border border-rule bg-page p-2 text-ink-2 hover:border-rule-strong hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink shrink-0 transition-colors"
          aria-label={`View ${label} on ARC Explorer`}
          title="View on ARC Explorer"
        >
          <ExternalLink className="h-4 w-4" />
        </a>
      </div>
    </div>
  );
}


