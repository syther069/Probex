import type { ReactNode } from 'react';
import DocsHeader from '@/components/docs/DocsHeader';
import DocsSearch from '@/components/docs/DocsSearch';
import DocsSidebar from '@/components/docs/DocsSidebar';
import { getDocsSearchIndex } from '@/lib/docs-content';

/** The docs are a site of their own: their header, their menu, and nothing of the app around them. */
export default function DocsLayout({ children }: { children: ReactNode }) {
  const searchRecords = getDocsSearchIndex();

  return (
    <>
      <DocsSearch records={searchRecords} />
      <DocsHeader />
      <div className="mx-auto flex w-full max-w-page">
        <DocsSidebar />
        <main id="main" className="min-w-0 flex-1 overflow-x-hidden pb-16">{children}</main>
      </div>
    </>
  );
}
