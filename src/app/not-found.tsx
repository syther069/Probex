import PageContainer from '@/components/layout/PageContainer';
import { buttonClasses } from '@/components/ui/Button';
import Link from 'next/link';

export default function NotFound() {
  return (
    <PageContainer className="flex min-h-[60vh] items-center py-16">
      <section className="max-w-reading">
        <p className="font-mono text-sm text-ink-3">404</p>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-ink">Page not found</h1>
        <p className="mt-3 text-[15px] leading-relaxed text-ink-2">
          This market or page does not exist, or its link has changed.
        </p>
        <div className="mt-6 flex gap-3">
          <Link href="/markets" className={buttonClasses('primary')}>Browse markets</Link>
          <Link href="/" className={buttonClasses('secondary')}>Home</Link>
        </div>
      </section>
    </PageContainer>
  );
}
