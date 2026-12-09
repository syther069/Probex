import type { HTMLAttributes, ReactNode, TdHTMLAttributes, ThHTMLAttributes } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { cx } from './cx';

/** Dense bordered table; wraps in a horizontal scroller so narrow screens never scroll the page. */
export function Table({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cx('w-full overflow-x-auto', className)}>
      <table className="w-full border-collapse text-sm">{children}</table>
    </div>
  );
}

export function Tr({ interactive, className, ...rest }: HTMLAttributes<HTMLTableRowElement> & { interactive?: boolean }) {
  return (
    <tr
      className={cx('border-b border-rule last:border-b-0', interactive && 'cursor-pointer transition-colors duration-150 hover:bg-sunken', className)}
      {...rest}
    />
  );
}

export function Th({
  numeric, sorted, className, children, ...rest
}: ThHTMLAttributes<HTMLTableCellElement> & { numeric?: boolean; sorted?: 'asc' | 'desc' }) {
  return (
    <th
      scope="col"
      aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined}
      className={cx('h-10 whitespace-nowrap px-3 text-left text-xs font-medium text-ink-3', numeric && 'text-right', className)}
      {...rest}
    >
      <span className="inline-flex items-center gap-1">
        {children}
        {sorted === 'asc' && <ArrowUp aria-hidden className="h-3 w-3" />}
        {sorted === 'desc' && <ArrowDown aria-hidden className="h-3 w-3" />}
      </span>
    </th>
  );
}

export function Td({ numeric, className, ...rest }: TdHTMLAttributes<HTMLTableCellElement> & { numeric?: boolean }) {
  return <td className={cx('px-3 py-3 align-middle text-ink', numeric && 'text-right num font-mono', className)} {...rest} />;
}
