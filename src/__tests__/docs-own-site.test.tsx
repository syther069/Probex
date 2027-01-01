import { readdirSync, readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

/** Owner, 26 December 2026: the docs are apart from the app, and every link to them opens a new tab. */
const at = vi.hoisted(() => ({ path: '/docs/settlement' }));
vi.mock('@/app/support/SupportForm', () => ({ default: () => null }));
vi.mock('next/navigation', () => ({ usePathname: () => at.path, useRouter: () => ({ push: () => {} }) }));
vi.mock('@/hooks/useUnclaimedWinnings', () => ({ useUnclaimedWinnings: () => 0 }));
vi.mock('@/components/layout/AppTopBar', () => ({ default: () => <i>APP BAR</i>, TopBarActions: () => null }));
vi.mock('@/components/layout/TestnetBanner', () => ({ default: () => <i>BANNER</i> }));
const { default: AppFrame } = await import('@/components/layout/AppFrame');
const { default: MobileBottomNav } = await import('@/components/layout/MobileBottomNav');
const { default: DocsHeader } = await import('@/components/docs/DocsHeader');
const { default: SiteLink } = await import('@/components/ui/SiteLink');
const { default: InkLink } = await import('@/components/ui/InkLink');
const { default: Footer } = await import('@/components/layout/Footer');
const { default: SupportPage } = await import('@/app/support/page');
const { AppSidebarView } = await import('@/components/layout/AppSidebar');
const { TestnetBannerView } = await vi.importActual<typeof import('@/components/layout/TestnetBanner')>('@/components/layout/TestnetBanner');
const html = renderToStaticMarkup;

/** Every link to the docs in some markup, with whether it opens a new tab. */
const docsLinks = (markup: string) => [...markup.matchAll(/<a[^>]*href="\/docs[^"]*"[^>]*>/g)].map(([tag]) => tag);

describe('the docs are their own site', () => {
  it('have no app sidebar, app bar, banner or bottom menu around them', () => {
    for (const path of ['/docs', '/docs/settlement']) {
      at.path = path;
      expect(html(<AppFrame><p>PAGE</p></AppFrame>)).toBe('<p>PAGE</p>');
      expect(html(<MobileBottomNav />)).toBe('');
    }
    at.path = '/docsy';
    expect(html(<AppFrame><p>PAGE</p></AppFrame>)).toContain('aria-label="Sidebar"');
    at.path = '/docs/settlement';
  });

  it('have their own header: docs home, menu, search, theme and the way to the app', () => {
    const header = html(<DocsHeader />);
    expect(header).toContain('href="/docs"');
    expect(header).toContain('href="/markets"');
    expect(header).toContain('Open app');
    for (const label of ['Open documentation menu', 'Search documentation', 'Switch to']) expect(header).toContain(label);
    expect(header).not.toMatch(/Portfolio|Connect wallet|Sign in/);
  });
});

describe('links to the docs open a new tab', () => {
  it('and say so to screen readers; other links stay in the tab', () => {
    for (const link of [html(<SiteLink href="/docs/rules">Rules</SiteLink>), html(<InkLink href="/docs/rules">Rules</InkLink>)]) {
      expect(link).toMatch(/target="_blank"/);
      expect(link).toMatch(/rel="noopener/);
      expect(link).toContain('(opens in a new tab)');
    }
    expect(html(<SiteLink href="/markets">Markets</SiteLink>)).not.toContain('target=');
  });

  it('in the sidebar, footer, support page and notice', () => {
    for (const markup of [html(<AppSidebarView pathname="/markets" />), html(<Footer />), html(<SupportPage />), html(<TestnetBannerView />), html(<TestnetBannerView pill />)]) {
      const links = docsLinks(markup);
      expect(links.length).toBeGreaterThan(0);
      for (const tag of links) expect(tag).toContain('target="_blank"');
    }
  });

  it('nowhere in the app does a plain link lead to the docs', () => {
    for (const file of (readdirSync('src', { recursive: true }) as string[]).map((f) => `src/${f.replace(/\\/g, '/')}`)) {
      if (!file.endsWith('.tsx') || /__tests__|\/docs\//.test(file)) continue;
      const code = readFileSync(file, 'utf8');
      expect(code, file).not.toMatch(/<Link\b[^>]*\/docs/);
    }
  });
});
