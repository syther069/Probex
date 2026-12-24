'use client';

import toast, { type Toast } from 'react-hot-toast';
import { CheckCircle2, X } from 'lucide-react';
import { activeArcNetwork } from '@/lib/arc-network';
import { cx } from './cx';
import InkLink from './InkLink';
import CopyButton from './CopyButton';

const TX_HASH = /^0x[a-fA-F0-9]{64}$/;

/** Explorer page for a transaction (on the build network unless told otherwise), or null for anything that is not a tx hash. */
export function arcTxUrl(hash: string | null | undefined, explorer: string = activeArcNetwork.explorer): string | null {
  return hash && TX_HASH.test(hash) ? `${explorer}/tx/${hash}` : null;
}

export const shortHash = (hash: string) => `${hash.slice(0, 6)}…${hash.slice(-4)}`;

/** The toast body: what happened, the short hash, a copy button and a link to the Arc explorer. */
export function TxToastCard({ t, title, detail, hash, explorer, onDismiss }: { t: Pick<Toast, 'visible'>; title: string; detail?: string; hash: string; explorer?: string; onDismiss: () => void }) {
  const url = arcTxUrl(hash, explorer);
  return (
    <div
      role="status"
      className={cx(
        'pointer-events-auto flex w-[min(360px,calc(100vw-32px))] items-start gap-3 rounded-xl border border-rule bg-panel p-4 text-sm text-ink shadow-card',
        'transition-all duration-300 ease-out',
        t.visible ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0',
      )}
    >
      <CheckCircle2 aria-hidden size={18} className="mt-0.5 shrink-0 text-success" />
      <div className="min-w-0 flex-1 space-y-1.5">
        <p className="font-medium">{title}</p>
        {detail && <p className="text-ink-2">{detail}</p>}
        <div className="flex items-center gap-2">
          <code className="font-mono text-xs text-ink-2 num">{shortHash(hash)}</code>
          <CopyButton value={hash} label="transaction hash" className="h-6 w-6" />
        </div>
        {url && <InkLink href={url} external className="text-xs">View on Arc explorer</InkLink>}
      </div>
      <button type="button" onClick={onDismiss} aria-label="Dismiss" className="rounded-md p-1 text-ink-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta">
        <X aria-hidden size={14} />
      </button>
    </div>
  );
}

/**
 * Shows a confirmed transaction: title, optional detail and its hash linked to the Arc explorer.
 * Falls back to a plain success toast when there is no real transaction hash.
 */
export function showTxToast({ title, detail, hash, id, explorer }: { title: string; detail?: string; hash: string | null | undefined; id?: string; explorer?: string }) {
  if (!hash || !TX_HASH.test(hash)) {
    toast.success(detail ? `${title} ${detail}` : title, id ? { id } : undefined);
    return;
  }
  toast.custom((t) => <TxToastCard t={t} title={title} detail={detail} hash={hash} explorer={explorer} onDismiss={() => toast.dismiss(t.id)} />, { id, duration: 8000 });
}
