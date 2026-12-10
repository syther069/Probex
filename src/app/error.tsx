'use client';

import { useEffect } from 'react';
import PageContainer from '@/components/layout/PageContainer';
import Button from '@/components/ui/Button';

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('Page data unavailable:', error);
  }, [error]);

  return (
    <PageContainer className="flex min-h-[60vh] items-center py-16">
      <section role="alert" className="max-w-reading">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">This page could not load</h1>
        <p className="mt-3 text-[15px] leading-relaxed text-ink-2">
          Something went wrong on our side. Try again; if it keeps happening, the service may still be recovering.
        </p>
        <div className="mt-6 flex gap-3">
          <Button onClick={reset}>Try again</Button>
          <Button href="/status" variant="secondary">Service status</Button>
        </div>
      </section>
    </PageContainer>
  );
}
