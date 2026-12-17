import type { ReactNode } from 'react';
import Chip, { type ChipTone } from '@/components/ui/Chip';

/** Title block: category and state chips, the question, closing time, actions (share) and where the market came from. */
export default function MarketHeader({
  title, category, chips, status, closes, actions, origin = null,
}: {
  title: string;
  category: string;
  chips: ReactNode;
  status: { label: string; tone: ChipTone };
  closes: ReactNode;
  actions: ReactNode;
  /** Origin badges (From X, a similar market elsewhere, trend). */
  origin?: ReactNode;
}) {
  return (
    <header className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {chips}
        <Chip className="capitalize">{category}</Chip>
        <Chip tone={status.tone}>{status.label}</Chip>
      </div>
      <h1 className="break-words text-[24px] font-semibold leading-[1.25] tracking-[-0.02em] text-ink sm:text-[30px]">{title}</h1>
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-ink-2">
        <div className="num">{closes}</div>
        {actions}
      </div>
      {origin && <div className="flex flex-wrap items-center gap-2">{origin}</div>}
    </header>
  );
}
