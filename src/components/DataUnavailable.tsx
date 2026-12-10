import { buttonClasses } from '@/components/ui/Button';
import PageContainer from '@/components/layout/PageContainer';

/** Shown instead of a page when its data source is down, so missing data is never shown as zero. */
export default function DataUnavailable() {
  return (
    <PageContainer className="flex min-h-[60vh] items-center py-16">
      <section role="alert" className="max-w-reading">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Market data is unavailable right now</h1>
        <p className="mt-3 text-[15px] leading-relaxed text-ink-2">
          Probex could not reach its data service. Nothing on this page is shown until it can load real figures.
          Try again in a minute.
        </p>
        <div className="mt-6 flex gap-3">
          {/* A plain link reloads the server page, which retries the data source. */}
          <a href="" className={buttonClasses('primary')}>Try again</a>
          <a href="/status" className={buttonClasses('secondary')}>Service status</a>
        </div>
      </section>
    </PageContainer>
  );
}
