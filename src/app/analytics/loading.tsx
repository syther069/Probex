import PageContainer from '@/components/layout/PageContainer';
import Skeleton from '@/components/ui/Skeleton';

export default function AnalyticsLoading() {
  return (
    <PageContainer className="pt-8 pb-24 md:pb-16" aria-busy="true">
      <Skeleton className="h-9 w-40" />
      <Skeleton className="mt-2 h-4 w-72" />
      <div className="mt-6 grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">
        {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-[76px]" />)}
      </div>
      <div className="mt-6 grid gap-4 lg:grid-cols-3">
        <Skeleton className="h-[360px] lg:col-span-2" />
        <Skeleton className="h-[360px]" />
      </div>
    </PageContainer>
  );
}
