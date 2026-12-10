import type { DocsArticle } from '@/lib/docs-config';
import type { DocsHeading } from '@/lib/docs-content';
import { getAdjacentDocsArticles } from '@/lib/docs-config';
import DocsBreadcrumbs from './DocsBreadcrumbs';
import DocsLinkCard from './DocsLinkCard';
import DocsMarkdown from './DocsMarkdown';
import DocsPagination from './DocsPagination';
import DocsTableOfContents from './DocsTableOfContents';

const statusBadgeStyles: Record<DocsArticle['status'], { label: string; classes: string }> = {
  implemented: {
    label: 'Live on Testnet',
    classes: 'border-rule bg-sunken text-ink',
  },
  planned: {
    label: 'Planned Architecture',
    classes: 'border-rule-strong bg-panel text-ink-2',
  },
  testnet: {
    label: 'Arc Testnet Only',
    classes: 'border-rule-strong bg-sunken text-ink',
  },
  risk: {
    label: 'Security & Trust Notice',
    classes: 'border-rule-strong bg-sunken text-ink',
  },
  reference: {
    label: 'Protocol Reference',
    classes: 'border-rule bg-sunken text-ink-2',
  },
};

const overviewPaths = [
  {
    href: '/docs/getting-started',
    eyebrow: 'I want to predict',
    title: 'Start on Arc Testnet',
    description: 'Set up MetaMask or Rabby, switch to Arc Testnet (5042002), obtain testnet USDC, and submit your first stake.',
  },
  {
    href: '/docs/how-it-works',
    eyebrow: 'I want to understand',
    title: 'Protocol Architecture',
    description: 'Understand how AI probability models, Follow vs Fade pari-mutuel pools, owner resolution, and manual claims interact.',
  },
  {
    href: '/docs/contracts',
    eyebrow: 'I want to build',
    title: 'Inspect Deployed Contracts',
    description: 'View the verified ArcSignal.sol contract address, public ABI interfaces, event definitions, and current trust limits.',
  },
];

export default function DocsArticlePage({
  article,
  body,
  headings,
}: {
  article: DocsArticle;
  body: string;
  headings: DocsHeading[];
}) {
  const isOverview = article.slug === '';
  const adjacent = getAdjacentDocsArticles(article.slug);
  const statusMeta = statusBadgeStyles[article.status];

  return (
    <div className="mx-auto flex w-full max-w-7xl justify-center px-4 py-8 sm:px-8 sm:py-12 lg:px-12 xl:gap-14">
      {/* Central Article Column (~720-760px wide) */}
      <article id="main-content" className="w-full max-w-[760px] min-w-0 ">
        <DocsBreadcrumbs title={article.title} isOverview={isOverview} />

        {/* Article Header */}
        <header className="mb-10 border-b border-rule pb-8">
          <div className="mb-4 flex flex-wrap items-center gap-2.5">
            <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-ink">
              Protocol Documentation
            </span>
            <span className="text-ink-2/50 font-mono text-xs">•</span>
            <span
              className={`rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider ${statusMeta.classes}`}
            >
              {statusMeta.label}
            </span>
          </div>

          <h1 className="text-[28px] font-semibold leading-tight tracking-tight text-ink sm:text-[36px]">
            {article.title}
          </h1>

          <p className="mt-4 text-base sm:text-lg leading-relaxed text-ink-2 ">
            {article.description}
          </p>
        </header>

        {/* Collapsible Table of Contents for Tablet/Mobile */}
        <DocsTableOfContents headings={headings} mode="mobile" />

        {/* Overview Three Paths (rendered only on /docs overview) */}
        {isOverview ? (
          <section aria-labelledby="choose-path" className="mb-12">
            <div className="mb-4">
              <h2 id="choose-path" className="text-xl font-bold text-ink">
                Choose your path
              </h2>
              <p className="mt-1 text-sm text-ink-2 ">
                Probex establishes distinct boundaries for market participants, researchers, and developers. Select your primary journey:
              </p>
            </div>
            <div className="grid gap-3.5 sm:grid-cols-1">
              {overviewPaths.map((path) => (
                <DocsLinkCard key={path.href} {...path} />
              ))}
            </div>
          </section>
        ) : null}

        {/* Markdown Content */}
        <DocsMarkdown source={body} />

        {/* Article Pagination */}
        <DocsPagination previous={adjacent.previous} next={adjacent.next} />
      </article>

      {/* Desktop Sticky Table of Contents Rail */}
      <DocsTableOfContents headings={headings} mode="desktop" />
    </div>
  );
}

