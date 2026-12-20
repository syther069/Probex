import PageContainer from '@/components/layout/PageContainer';
import Skeleton from '@/components/ui/Skeleton';

export default function ProfileLoading() {
  return (
    <PageContainer className="pt-8 pb-24 md:pb-16" aria-busy="true">
      <div className="flex items-start gap-4">
        <Skeleton className="h-16 w-16 rounded-full" />
        <div className="space-y-2 pt-1">
          <Skeleton className="h-7 w-48" />
          <Skeleton className="h-4 w-32" />
        </div>
      </div>
      <div className="mt-8 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[76px]" />)}
      </div>
      <div className="mt-10 space-y-2">
        {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-12" />)}
      </div>
    </PageContainer>
  );
}
