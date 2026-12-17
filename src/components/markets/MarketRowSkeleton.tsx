import Skeleton from '@/components/ui/Skeleton';
import { cx } from '@/components/ui/cx';
import { MARKET_ROW_GRID } from './marketRowGrid';

/** Placeholder row with the same columns as MarketRow: title, scale, Trade toggle. */
export function MarketRowSkeleton() {
  return (
    <div className={cx(MARKET_ROW_GRID, 'border-b border-rule px-4 py-4')}>
      <div className="space-y-2">
        <div className="flex gap-1.5"><Skeleton className="h-6 w-20 rounded-full" /><Skeleton className="h-6 w-12 rounded-full" /></div>
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="h-3 w-28" />
      </div>
      <div className="space-y-2">
        <Skeleton className="h-3 w-full" />
        <Skeleton className="h-1.5 w-full rounded-full" />
        <Skeleton className="h-3 w-32" />
      </div>
      <Skeleton className="h-9 w-full lg:ml-auto lg:w-20" />
    </div>
  );
}
