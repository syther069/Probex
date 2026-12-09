import type { ReactNode } from 'react';
import Button from '@/components/ui/Button';

/**
 * Frame for the trade controls. The controls themselves (side buttons, claim, position) come from the market page,
 * which keeps all trade logic; signed-out visitors get a Sign in action first.
 */
export default function TradePanel({
  title, subtitle, needsSignIn, onSignIn, children,
}: { title: string; subtitle?: string; needsSignIn: boolean; onSignIn: () => void; children: ReactNode }) {
  return (
    <div className="space-y-5 rounded-xl border border-rule bg-panel p-5">
      <div>
        <h2 className="text-lg font-semibold tracking-[-0.01em] text-ink">{title}</h2>
        {subtitle && <p className="mt-0.5 text-sm text-ink-2">{subtitle}</p>}
      </div>
      {needsSignIn && (
        <div className="space-y-2">
          <Button size="lg" className="w-full" onClick={onSignIn}>Sign in to trade</Button>
          <p className="text-xs text-ink-3">A passkey account takes a few seconds. You can still read everything without one.</p>
        </div>
      )}
      {children}
    </div>
  );
}
