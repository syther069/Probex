import type { ReactNode } from 'react';
import Chip, { type ChipTone } from '@/components/ui/Chip';

/** Title block: category, version and state chips, the question, closing time and actions (share). */
export default function MarketHeader({
  title, category, chips, status, closes, actions,
}: {
  title: string;
  category: string;
  chips: ReactNode;
  status: { label: string; tone: ChipTone };
  closes: ReactNode;
  actions: ReactNode;
}) {
  return (
    <header className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Chip className="capitalize">{category}</Chip>
        {chips}
        <Chip tone={status.tone}>{status.label}</Chip>
      </div>
      <h1 className="break-words text-[24px] font-semibold leading-[1.25] tracking-[-0.02em] text-ink sm:text-[30px]">{title}</h1>
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-ink-2">
        <div className="num">{closes}</div>
        {actions}
      </div>
    </header>
  );
}
