import PageContainer from '@/components/layout/PageContainer';
import Skeleton from '@/components/ui/Skeleton';

export default function LeaderboardLoading() {
  return (
    <PageContainer className="pt-8 pb-24 md:pb-16" aria-busy="true">
      <Skeleton className="h-9 w-56" />
      <Skeleton className="mt-2 h-4 w-80" />
      <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[76px]" />)}
      </div>
      <Skeleton className="mt-8 h-[420px]" />
    </PageContainer>
  );
}
