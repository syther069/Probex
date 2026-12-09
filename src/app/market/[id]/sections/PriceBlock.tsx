import { Sparkle } from 'lucide-react';

function Stat({ label, children, hint, ai = false }: { label: string; children: React.ReactNode; hint?: string | null; ai?: boolean }) {
  return (
    <div className="min-w-0 space-y-1">
      <p className="text-[13px] text-ink-3">{label}</p>
      <p className={`flex items-start gap-1.5 font-mono text-lg font-semibold leading-snug num ${ai ? 'text-ai' : 'text-ink'}`}>
        {ai && <Sparkle aria-hidden className="mt-1 h-4 w-4 shrink-0" />}
        <span className="min-w-0 break-words">{children}</span>
      </p>
      {hint && <p className="text-xs text-ink-3">{hint}</p>}
    </div>
  );
}

/** The four numbers people check first. Missing values show a dash. */
export default function PriceBlock({
  aiPick, agreement, forecast, priceLabel, price, liquidity,
}: {
  aiPick: string | null;
  agreement: string | null;
  forecast: string | null;
  priceLabel: string;
  price: string | null;
  liquidity: string | null;
}) {
  return (
    <div className="grid grid-cols-2 gap-x-6 gap-y-5 rounded-xl border border-rule bg-panel p-5 xl:grid-cols-4">
      <Stat label="AI pick" hint={aiPick ? agreement : null} ai>{aiPick ?? '—'}</Stat>
      <Stat label="AI forecast" ai>{forecast ?? '—'}</Stat>
      <Stat label={priceLabel}>{price ?? '—'}</Stat>
      <Stat label="Liquidity">{liquidity ?? '—'}</Stat>
    </div>
  );
}
