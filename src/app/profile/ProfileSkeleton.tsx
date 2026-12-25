import { RecordSkeleton } from '@/components/profile/ProfileRecord';
import PageContainer from '@/components/layout/PageContainer';
import Skeleton from '@/components/ui/Skeleton';

/** Never shorter than the window: a scrollbar that comes later makes the page narrower and moves everything. */
export const PROFILE_PAGE = 'min-h-dvh pt-8 pb-24 md:pb-16';

/** The shape of the profile page, so nothing moves when the content arrives. */
export function ProfileSkeleton() {
  return (
    <PageContainer className={PROFILE_PAGE} aria-busy="true">
      <div className="mb-7 space-y-3"><Skeleton className="h-10 w-40" /><Skeleton className="h-5 w-full max-w-md" /></div>
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <Skeleton className="h-[196px] rounded-2xl" />
        <div className="space-y-6"><Skeleton className="h-[164px] rounded-2xl" /><Skeleton className="h-[128px] rounded-2xl" /></div>
      </div>
      <RecordSkeleton />
    </PageContainer>
  );
}
