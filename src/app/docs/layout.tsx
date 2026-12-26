import type { ReactNode } from 'react';
import DocsMobileMenu from '@/components/docs/DocsMobileMenu';
import DocsSearch, { DocsSearchButton } from '@/components/docs/DocsSearch';
import DocsSidebar from '@/components/docs/DocsSidebar';
import { getDocsSearchIndex } from '@/lib/docs-content';

/** Docs sit under the site header. Below lg a slim bar holds the section menu and search. */
export default function DocsLayout({ children }: { children: ReactNode }) {
  const searchRecords = getDocsSearchIndex();

  return (
    <>
      <DocsSearch records={searchRecords} />
      <div className="sticky top-16 z-40 flex h-12 items-center gap-2 border-b border-rule bg-page/95 px-4 backdrop-blur sm:px-6 lg:hidden">
        <DocsMobileMenu />
        <span className="text-sm font-medium text-ink">Docs</span>
        <DocsSearchButton className="ml-auto w-auto" />
      </div>
      <div className="mx-auto flex w-full max-w-page">
        <DocsSidebar />
        <main id="main" className="min-w-0 flex-1 overflow-x-hidden pb-24 md:pb-16">{children}</main>
      </div>
    </>
  );
}
