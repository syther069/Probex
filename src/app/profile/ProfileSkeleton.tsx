import PageContainer from '@/components/layout/PageContainer';
import Skeleton from '@/components/ui/Skeleton';

/** The shape of the profile page, so nothing moves when the content arrives. */
export function ProfileSkeleton() {
  return (
    <PageContainer className="pt-8 pb-24 md:pb-16" aria-busy="true">
      <div className="mb-7 space-y-3"><Skeleton className="h-10 w-40" /><Skeleton className="h-5 w-full max-w-md" /></div>
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <Skeleton className="h-[196px] rounded-2xl" />
        <div className="space-y-6"><Skeleton className="h-[164px] rounded-2xl" /><Skeleton className="h-[128px] rounded-2xl" /></div>
      </div>
    </PageContainer>
  );
}
