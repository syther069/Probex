'use client';

import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { tradingDesign, useTradingDialog } from '@/components/layout/TradingDesign';

export const panelButton = 'flex w-full items-center justify-center gap-2 rounded-xl bg-[#ddb7ff] px-4 py-3 text-sm font-semibold text-[#240b35] transition hover:bg-[#ddb7ff]/90 disabled:pointer-events-none disabled:opacity-50';
export const panelGhost = 'flex w-full items-center justify-center gap-2 rounded-xl border border-white/10 bg-white/[0.04] px-4 py-3 text-sm font-semibold text-[#b0abb5] transition hover:text-white';
export const panelInput = 'w-full rounded-xl border border-white/10 bg-[#1b1b1e] px-4 py-3 text-sm text-white outline-none transition focus:border-[#ddb7ff]/60';
export const panelLabel = 'mb-2 mt-4 block font-mono text-[10px] uppercase tracking-wider text-[#94a3b8]';

/** Shared dialog frame for the deposit and withdraw panels. */
export default function PanelShell({ isOpen, onClose, title, children }: Readonly<{ isOpen: boolean; onClose: () => void; title: string; children: React.ReactNode }>) {
  if (!isOpen || typeof document === 'undefined') return null;
  return createPortal(<Frame onClose={onClose} title={title}>{children}</Frame>, document.body);
}

function Frame({ onClose, title, children }: Readonly<{ onClose: () => void; title: string; children: React.ReactNode }>) {
  const ref = useTradingDialog(true);
  return (
    <div className={`${tradingDesign} fixed inset-0 z-[9999] flex items-center justify-center bg-black/80 p-4 backdrop-blur-md`} onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        ref={ref}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        className="relative max-h-[calc(100dvh-24px)] w-full max-w-[440px] overflow-y-auto rounded-2xl border border-white/[0.1] bg-[#1c1b1b] p-6 text-[#f1eef4] shadow-[0_25px_60px_rgba(0,0,0,0.9)]"
      >
        <button type="button" aria-label="Close" onClick={onClose} className="absolute right-4 top-4 text-[#b0abb5] hover:text-[#f1eef4]"><X size={18} /></button>
        <h2 className="text-lg font-semibold">{title}</h2>
        {children}
      </div>
    </div>
  );
}
