import PageContainer from '@/components/layout/PageContainer';
import Skeleton from '@/components/ui/Skeleton';
import { MarketRowSkeleton } from '@/components/markets/MarketRowSkeleton';

export default function MarketsLoading() {
  return (
    <PageContainer className="pt-8 pb-24 md:pb-12">
      <div className="space-y-6" role="status" aria-label="Loading markets">
        <div className="space-y-2">
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </div>
        <div className="flex flex-col gap-3 lg:flex-row lg:justify-between">
          <Skeleton className="h-10 w-80 max-w-full" />
          <Skeleton className="h-10 w-full lg:w-96" />
        </div>
        <div className="overflow-hidden rounded-xl border border-rule bg-panel">
          {Array.from({ length: 6 }).map((_, i) => <MarketRowSkeleton key={i} />)}
        </div>
      </div>
    </PageContainer>
  );
}
