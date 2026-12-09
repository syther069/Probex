'use client';

import Button from '@/components/ui/Button';

/** Fixed bar under 1024px: YES and NO prices with a Trade button that opens the trade sheet. Sits above the bottom nav. */
export default function MobileTradeBar({ yes, no, onOpen, label = 'Trade' }: { yes: string | null; no: string | null; onOpen: () => void; label?: string }) {
  return (
    <div className="fixed inset-x-0 bottom-[calc(60px+env(safe-area-inset-bottom))] z-30 border-t border-rule bg-page/95 px-4 py-2.5 backdrop-blur md:bottom-0 lg:hidden">
      <div className="mx-auto flex max-w-page items-center gap-4">
        <p className="flex items-baseline gap-1.5 text-sm">
          <span className="font-medium text-yes">YES</span>
          <span className="font-mono font-semibold text-ink num">{yes ?? '—'}</span>
        </p>
        <p className="flex items-baseline gap-1.5 text-sm">
          <span className="font-medium text-no">NO</span>
          <span className="font-mono font-semibold text-ink num">{no ?? '—'}</span>
        </p>
        <Button className="ml-auto" onClick={onOpen}>{label}</Button>
      </div>
    </div>
  );
}
