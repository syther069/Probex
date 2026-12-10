import type { ReactNode } from 'react';
import { cx } from '@/components/ui/cx';

const WIDTHS = {
  default: 'max-w-page',
  reading: 'max-w-reading',
  full: '',
} as const;

/** Page content column: centered, capped at 1440px (or 72ch for reading pages), with the page gutters. */
export default function PageContainer({
  width = 'default',
  padded = true,
  className,
  children,
  'aria-busy': busy,
}: {
  width?: keyof typeof WIDTHS;
  /** Horizontal gutters. Off for pages whose own content still sets them. */
  padded?: boolean;
  className?: string;
  children: ReactNode;
  'aria-busy'?: boolean | 'true' | 'false';
}) {
  return (
    <main id="main" aria-busy={busy} className={cx('mx-auto w-full min-w-0', WIDTHS[width], padded && 'px-4 sm:px-6 lg:px-8', className)}>
      {children}
    </main>
  );
}
