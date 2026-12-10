import Skeleton from '@/components/ui/Skeleton';
import { cx } from '@/components/ui/cx';
import { MARKET_ROW_GRID } from './marketRowGrid';

/** Placeholder row with the same columns as MarketRow. */
export function MarketRowSkeleton() {
  return (
    <div className={cx(MARKET_ROW_GRID, 'border-b border-rule px-4 py-4')}>
      <div className="col-span-3 space-y-2 lg:col-span-1">
        <div className="flex gap-1.5"><Skeleton className="h-6 w-20 rounded-full" /><Skeleton className="h-6 w-12 rounded-full" /></div>
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="h-3 w-28" />
      </div>
      <Skeleton className="h-4 w-20" />
      <Skeleton className="h-4 w-16" />
      <Skeleton className="h-4 w-16" />
      <Skeleton className="hidden h-4 w-16 2xl:block" />
      <div className="col-span-3 hidden gap-2 lg:col-span-1 lg:flex"><Skeleton className="h-10 flex-1" /><Skeleton className="h-10 flex-1" /></div>
    </div>
  );
}
