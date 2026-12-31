import DocsNav from './DocsNav';
import { DocsSearchButton } from './DocsSearch';

export default function DocsSidebar() {
  return (
    <aside className="hidden w-[272px] shrink-0 border-r border-rule bg-page lg:block" aria-label="Documentation sidebar">
      <div className="scroll-quiet sticky top-[calc(4rem+var(--net-bar))] flex h-[calc(100vh-4rem-var(--net-bar))] flex-col gap-4 overflow-y-auto px-4 py-6">
        <DocsSearchButton className="shrink-0" />
        <DocsNav label="Documentation sections" />
      </div>
    </aside>
  );
}
