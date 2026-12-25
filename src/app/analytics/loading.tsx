import PageContainer from '@/components/layout/PageContainer';
import Skeleton from '@/components/ui/Skeleton';

export default function AnalyticsLoading() {
  return (
    <PageContainer className="pt-8 pb-24 md:pb-16" aria-busy="true">
      <Skeleton className="h-9 w-40" />
      <Skeleton className="mt-2 h-4 w-72 max-w-full" />
      <Skeleton className="mt-7 h-8 w-[560px] max-w-full" />
      <div className="mt-5 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[116px]" />)}
      </div>
      <Skeleton className="mt-14 h-8 w-56" />
      <div className="mt-8 grid gap-3 sm:grid-cols-3 sm:gap-4">
        {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-[176px]" />)}
      </div>
      <Skeleton className="mt-6 h-[280px]" />
    </PageContainer>
  );
}
