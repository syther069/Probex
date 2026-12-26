import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { showTestnetBanner, TestnetBannerView } from '@/components/layout/TestnetBanner';
import { AppTopBarView, NAV_PRIMARY, NAV_MARKETING } from '@/components/layout/AppTopBarView';
import { NAV_MORE } from '@/components/layout/MoreMenu';
import { MobileBottomNavView } from '@/components/layout/MobileBottomNav';
import PageContainer from '@/components/layout/PageContainer';
import { filterMarkets } from '@/components/layout/MarketSearch';

describe('testnet banner by network', () => {
  it('shows on testnet and never on mainnet', () => {
    expect(showTestnetBanner('testnet')).toBe(true);
    expect(showTestnetBanner('mainnet')).toBe(false);
  });
});

describe('testnet banner view', () => {
  it('links to the guide and can be dismissed', () => {
    const html = renderToStaticMarkup(<TestnetBannerView onDismiss={() => {}} />);
    expect(html).toContain('href="/docs/first-trade"');
    expect(html).toContain('aria-label="Dismiss testnet notice"');
  });
});

describe('more menu theme', () => {
  it('offers the theme switch to signed-out visitors', async () => {
    const { MoreMenuTheme } = await import('@/components/layout/MoreMenu');
    expect(renderToStaticMarkup(<MoreMenuTheme />)).toContain('role="radiogroup"');
  });
});

describe('app top bar', () => {
  const html = renderToStaticMarkup(<AppTopBarView pathname="/markets" variant="app" actions={null} more={null} search={null} />);

  it('links every primary destination and marks the current one', () => {
    for (const item of NAV_PRIMARY) expect(html).toContain(`href="${item.href}"`);
    expect(NAV_PRIMARY.map(i => i.href)).toEqual(['/markets', '/portfolio', '/analytics']);
    expect(html).toMatch(/href="\/markets"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/markets"/);
  });

  it('does not link the retired leaderboards', () => {
    expect(html).not.toContain('/leaderboard');
  });

  it('marketing variant shows marketing links and the open markets call to action', () => {
    const marketing = renderToStaticMarkup(<AppTopBarView pathname="/terms" variant="marketing" actions={null} more={null} search={null} />);
    for (const item of NAV_MARKETING) expect(marketing).toContain(`href="${item.href}"`);
    expect(marketing).toContain('Open markets');
  });
});

describe('more menu', () => {
  it('holds the secondary destinations', () => {
    const hrefs = NAV_MORE.map(i => i.href);
    for (const href of ['/profile', '/docs', '/support', '/status']) expect(hrefs).toContain(href);
    expect(NAV_MORE.find(i => i.label === 'GitHub')?.external).toBe(true);
  });
});

describe('mobile bottom nav', () => {
  it('has Markets, Portfolio, Search and Account', () => {
    const html = renderToStaticMarkup(<MobileBottomNavView pathname="/portfolio" onSearch={() => {}} />);
    for (const label of ['Markets', 'Portfolio', 'Search', 'Account']) expect(html).toContain(label);
    expect(html).toMatch(/aria-current="page"[^>]*>[\s\S]*?Portfolio/);
  });
});

describe('page container', () => {
  it('caps width per variant', () => {
    expect(renderToStaticMarkup(<PageContainer>x</PageContainer>)).toContain('max-w-page');
    expect(renderToStaticMarkup(<PageContainer width="reading">x</PageContainer>)).toContain('max-w-reading');
    expect(renderToStaticMarkup(<PageContainer width="full">x</PageContainer>)).not.toContain('max-w-');
  });
});

describe('market search filter', () => {
  const markets = [
    { marketId: '1', question: 'Will BTC close above $120k on Friday?', category: 'crypto' },
    { marketId: '2', question: 'Will the Fed cut rates in March?', category: 'macro' },
    { marketId: '3', question: undefined, category: 'sports' },
  ];

  it('matches words in any order, case-insensitively, and skips markets without a question', () => {
    expect(filterMarkets(markets, 'btc friday').map(m => m.marketId)).toEqual(['1']);
    expect(filterMarkets(markets, 'MACRO').map(m => m.marketId)).toEqual(['2']);
    expect(filterMarkets(markets, '').map(m => m.marketId)).toEqual(['1', '2']);
  });

  it('caps results', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ marketId: String(i), question: `Question ${i}`, category: 'x' }));
    expect(filterMarkets(many, 'question')).toHaveLength(8);
  });
});
