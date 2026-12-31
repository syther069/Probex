import Link from 'next/link';
import { ArrowRight, Fingerprint, ShieldCheck, Sparkles } from 'lucide-react';
import type { DocsArticle } from '@/lib/docs-config';
import type { DocsHeading } from '@/lib/docs-content';
import { docsSections, getAdjacentDocsArticles } from '@/lib/docs-config';
import Chip, { type ChipTone } from '@/components/ui/Chip';
import ByNetwork from '@/components/network/ByNetwork';
import DocsBreadcrumbs from './DocsBreadcrumbs';
import DocsCopyPage from './DocsCopyPage';
import DocsMarkdown from './DocsMarkdown';
import DocsPagination from './DocsPagination';
import DocsTableOfContents from './DocsTableOfContents';
import s from './docs.module.css';

const STATUS: Record<DocsArticle['status'], { label: string; tone: ChipTone }> = {
  live: { label: 'Live on testnet', tone: 'success' },
  planned: { label: 'Partly planned', tone: 'info' },
  risk: { label: 'Please read', tone: 'warning' },
  reference: { label: 'Reference', tone: 'neutral' },
};

function Hero({ article }: { article: DocsArticle }) {
  return (
    <header className={`${s.hero} mb-10`}>
      <div className="anim-rise">
        <h1 className="max-w-[14ch] text-[34px] font-semibold leading-[1.04] tracking-[-0.04em] sm:text-[46px]">{article.title}</h1>
        <p className="mt-4 max-w-[46ch] text-base leading-relaxed opacity-80 sm:text-[17px]">{article.description}</p>
        <div className="mt-7 flex flex-wrap gap-3">
          <Link href="/docs/first-trade" className={s.heroBtn}>Make your first trade <ArrowRight size={17} aria-hidden /></Link>
          <Link href="/docs/probex-101" className={s.heroGhost}>Probex 101</Link>
        </div>
        <ul className="mt-8 flex flex-wrap gap-x-6 gap-y-2.5 text-[13px] opacity-80">
          <li className="flex items-center gap-2"><Fingerprint size={16} aria-hidden /> You hold your own keys</li>
          <li className="flex items-center gap-2"><Sparkles size={16} aria-hidden /> The AI never decides a result</li>
          <li className="flex items-center gap-2"><ShieldCheck size={16} aria-hidden /> Anyone can dispute a result</li>
        </ul>
      </div>
    </header>
  );
}

export default function DocsArticlePage({ article, body, headings }: { article: DocsArticle; body: string; headings: DocsHeading[] }) {
  const isOverview = article.slug === '';
  const adjacent = getAdjacentDocsArticles(article.slug);
  const status = STATUS[article.status];

  return (
    <div className="mx-auto flex w-full max-w-7xl justify-center px-4 py-8 sm:px-8 sm:py-10 lg:px-10">
      <article id="main-content" className="w-full min-w-0 max-w-[760px]">
        {isOverview ? <Hero article={article} /> : (
          <>
            <DocsBreadcrumbs title={article.title} />
            <header className="anim-rise mb-8 border-b border-rule pb-7">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="text-sm font-medium text-ink-2">{docsSections.find((x) => x.id === article.section)?.label}</span>
                  <Chip tone={status.tone}>{status.label}</Chip>
                </div>
                <DocsCopyPage />
              </div>
              <h1 className="mt-4 text-[30px] font-semibold leading-[1.08] tracking-[-0.035em] text-ink sm:text-[40px]">{article.title}</h1>
              <p className="mt-3 text-base leading-relaxed text-ink-2 sm:text-lg">{article.description}</p>
            </header>
          </>
        )}

        {article.status === 'live' && (
          <ByNetwork testnet={null} mainnet={(
            <span role="note" className="mb-8 block rounded-2xl border border-info/30 bg-info/10 px-5 py-4 text-[14.5px] leading-relaxed text-ink">
              You are on mainnet. This page describes Arc Testnet, unless it says something else. Real USDC works differently: read{' '}
              <Link href="/docs/arc-mainnet" className="font-medium underline underline-offset-2">Trading on Arc mainnet</Link>.
            </span>
          )} />
        )}
        <DocsTableOfContents headings={headings} />
        <div id="docs-article"><DocsMarkdown source={body} /></div>
        <DocsPagination previous={adjacent.previous} next={adjacent.next} />
      </article>
    </div>
  );
}
