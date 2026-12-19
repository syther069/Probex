import type { ElementType, ReactNode } from 'react';
import { cx } from './cx';

/** A panel surface with a hairline rule. Use for distinct objects; dense lists use bordered rows instead. */
export default function Card({
  as: Tag = 'div', padded = true, className, children, ...rest
}: { as?: ElementType; padded?: boolean; className?: string; children: ReactNode } & Record<string, unknown>) {
  return (
    <Tag className={cx('rounded-2xl border border-rule/80 bg-panel shadow-card dark:shadow-none', padded && 'p-5 sm:p-6', className)} {...rest}>
      {children}
    </Tag>
  );
}
