import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { buttonClasses } from '@/components/ui/Button';
import Logo from '@/components/ui/Logo';
import ThemeIconButton from '@/components/ui/ThemeIconButton';
import DocsMobileMenu from './DocsMobileMenu';
import { DocsSearchButton } from './DocsSearch';

/** The docs have their own header: nothing of the app, only the way to it. */
export default function DocsHeader() {
  return (
    <header className="sticky top-[var(--net-bar)] z-40 border-b border-rule bg-page/90 backdrop-blur-xl supports-[backdrop-filter]:bg-page/75">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-3 focus:z-10 focus:rounded-full focus:bg-cta focus:px-4 focus:py-2 focus:text-sm focus:text-on-cta">
        Skip to content
      </a>
      <div className="mx-auto flex h-16 max-w-page items-center gap-2 px-4 sm:gap-3 sm:px-6">
        <DocsMobileMenu />
        <Link href="/docs" aria-label="Probex docs home" className="flex shrink-0 items-center gap-2.5 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta">
          <Logo size={26} />
          <span className="text-[18px] font-semibold tracking-[-0.03em] text-ink max-[380px]:hidden">Probex</span>
          <span className="rounded-full border border-rule px-2.5 py-0.5 text-xs font-medium text-ink-2">Docs</span>
        </Link>
        <div className="ml-auto flex min-w-0 items-center gap-1.5 sm:gap-2">
          <DocsSearchButton className="max-sm:w-9 max-sm:justify-center max-sm:px-0 sm:w-[240px] lg:hidden [&>span]:max-sm:hidden" />
          <ThemeIconButton />
          <Link href="/markets" className={buttonClasses('primary', 'sm')}>Open app <ArrowRight aria-hidden size={15} /></Link>
        </div>
      </div>
    </header>
  );
}
