import Link from 'next/link';
import type { ReactNode } from 'react';
import { cx } from '@/components/ui/cx';
import { ChevronRight, Info } from '@/components/ui/icons';
import Tooltip from '@/components/ui/Tooltip';
import type { Tip } from './tips';

export const PANEL = 'rounded-2xl border border-rule/80 bg-panel shadow-card dark:shadow-none';

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** The information icon behind a label. It goes beside a heading, never inside it, so it is no part of the heading's name. */
export function InfoTip({ tip, className }: { tip: Tip; className?: string }) {
  return (
    <Tooltip label={tip.text} className={cx('shrink-0 align-middle text-ink-3 hover:text-ink', className)}>
      <Info aria-hidden size={14} />
      <span className="sr-only">About {tip.label}</span>
    </Tooltip>
  );
}

/** One part of the page: a heading, one plain sentence, then the content. */
export function Section({ id, title, tip, sub, children }: { id: string; title: string; tip?: Tip; sub?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="mt-12 sm:mt-14">
      <div className="flex items-center gap-2">
        <h2 id={id} className="text-[22px] font-semibold leading-tight tracking-[-0.02em] text-ink sm:text-[26px]">{title}</h2>
        {tip && <InfoTip tip={tip} />}
      </div>
      {sub && <p className="mt-1.5 max-w-reading text-[15px] leading-relaxed text-ink-2">{sub}</p>}
      <div className="mt-5">{children}</div>
    </section>
  );
}

/** A headline number with what it means written under it, so nothing important hides in a tooltip. */
export function Figure({ tip, value, unit, note, tone }: { tip: Tip; value: string; unit?: string; note?: ReactNode; tone?: 'danger' }) {
  return (
    <div className={cx(PANEL, 'flex min-w-0 flex-col p-4 sm:p-5')}>
      <dt className="flex items-center gap-1.5 text-[13px] font-medium text-ink-3">{tip.label}<InfoTip tip={tip} /></dt>
      <dd className="mt-1.5 text-[24px] font-semibold leading-tight tracking-[-0.02em] text-ink sm:text-[28px]">
        {value}{unit && <> <span className="whitespace-nowrap text-[13px] font-medium tracking-normal text-ink-3">{unit}</span></>}
      </dd>
      {note && <dd className={cx('mt-1.5 text-[13px] leading-snug', tone === 'danger' ? 'font-medium text-danger' : 'text-ink-2')}>{note}</dd>}
    </div>
  );
}

const FOLD_LINE = 'inline-flex min-h-[44px] items-center gap-1.5 text-sm font-medium';

/** Closed until asked for. A plain details element, so it works with the keyboard and without JavaScript. */
export function Fold({ title, className, children }: { title: string; className?: string; children: ReactNode }) {
  return (
    <details className={cx('group/fold', className)}>
      <summary className={cx(FOLD_LINE, 'cursor-pointer list-none rounded text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta [&::-webkit-details-marker]:hidden')}>
        <ChevronRight aria-hidden size={16} className="shrink-0 text-ink-3 transition-transform duration-200 group-open/fold:rotate-90 motion-reduce:transition-none" />
        {title}
      </summary>
      <div className="pb-2 pt-2">{children}</div>
    </details>
  );
}

/** A fold with an information icon after its title. The icon lies over the line, because a button inside a summary would be part of its name. */
export function FoldWithTip({ title, tip, className, children }: { title: string; tip: Tip; className?: string; children: ReactNode }) {
  return (
    <div className={className}>
      <div className="relative">
        <Fold title={title}>{children}</Fold>
        <div className={cx(FOLD_LINE, 'pointer-events-none absolute left-0 top-0')}>
          <span aria-hidden className="w-4 shrink-0" />
          <span aria-hidden className="invisible">{title}</span>
          <InfoTip tip={tip} className="pointer-events-auto" />
        </div>
      </div>
    </div>
  );
}

export function MarketLink({ id, children, className }: { id: string; children: ReactNode; className?: string }) {
  return (
    <Link href={`/market/${id}`} className={cx('break-words rounded-sm font-medium text-ink underline-offset-[3px] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta', className)}>
      {children}
    </Link>
  );
}

/** The first cell of a row, read out by screen readers with every other cell of that row. */
export function RowHead({ className, children }: { className?: string; children: ReactNode }) {
  return <th scope="row" className={cx('px-3 py-3 text-left align-middle text-sm font-normal text-ink', className)}>{children}</th>;
}
