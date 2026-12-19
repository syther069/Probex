import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppSidebarView, SIDEBAR_MAIN, SIDEBAR_MORE, breadcrumbFor } from '@/components/layout/AppSidebar';
import { WalletMenuPanel } from '@/components/wallet/WalletMenuPanel';
import { AccountMenuPanel } from '@/components/account/AccountMenu';

describe('app sidebar', () => {
  const html = renderToStaticMarkup(<AppSidebarView pathname="/market/0xabc" badges={{ '/portfolio': '2' }} />);

  it('links the main destinations and marks Markets current on a market page', () => {
    expect(SIDEBAR_MAIN.map((i) => i.href)).toEqual(['/markets', '/portfolio', '/analytics']);
    for (const href of ['/markets', '/portfolio', '/analytics', '/profile', '/guide', '/docs']) expect(html).toContain(`href="${href}"`);
    expect(html).toMatch(/href="\/markets"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/markets"/);
  });

  it('keeps the unclaimed badge with a spoken label', () => {
    expect(html).toContain('2 to claim');
  });

  it('keeps the secondary destinations in the More group', () => {
    const hrefs = SIDEBAR_MORE.map((i) => i.href);
    for (const href of ['/support', '/status']) expect(hrefs).toContain(href);
    expect(SIDEBAR_MORE.find((i) => i.label === 'GitHub')?.external).toBe(true);
    expect(html).toContain('aria-expanded="false"');
  });

  it('labels every row for screen readers even when the rail is closed', () => {
    for (const label of ['Markets', 'Portfolio', 'Analytics', 'Profile', 'Guide', 'Docs']) expect(html).toContain(label);
    expect(html).toContain('rail-label');
  });

  it('does not link the retired leaderboards', () => {
    expect(html).not.toContain('/leaderboard');
  });
});

describe('breadcrumbFor', () => {
  it('names where you are', () => {
    expect(breadcrumbFor('/markets')).toEqual(['Markets']);
    expect(breadcrumbFor('/market/0xabc')).toEqual(['Markets', 'Market']);
    expect(breadcrumbFor('/portfolio')).toEqual(['Portfolio']);
    expect(breadcrumbFor('/profile')).toEqual(['Profile']);
    expect(breadcrumbFor('/profile/0xabc')).toEqual(['Profile', 'Public profile']);
    expect(breadcrumbFor('/docs/contracts')).toEqual(['Docs']);
    expect(breadcrumbFor('/somewhere-else')).toEqual([]);
  });
});

describe('wallet menu panel', () => {
  const address = '0x1234567890abcdef1234567890abcdef12345678';
  const html = renderToStaticMarkup(
    <WalletMenuPanel address={address} network="Arc Testnet" balance="12.5000 USDC" copied={false}
      onCopy={() => {}} onGetUsdc={() => {}} onDisconnect={() => {}} onNavigate={() => {}} />,
  );

  it('has a separate Profile button and the portfolio link', () => {
    expect(html).toContain('href="/profile"');
    expect(html).toContain('Your profile');
    expect(html).toContain('href="/portfolio"');
  });

  it('shows the full address with a copy control, the network and disconnect', () => {
    expect(html).toContain(address);
    expect(html).toContain('aria-label="Copy address"');
    expect(html).toContain('Arc Testnet');
    expect(html).toContain('Disconnect');
  });

  it('shows a dash when the balance is unknown', () => {
    const empty = renderToStaticMarkup(
      <WalletMenuPanel address={address} network="Arc Testnet" balance={null} copied={false}
        onCopy={() => {}} onGetUsdc={() => {}} onDisconnect={() => {}} onNavigate={() => {}} />,
    );
    expect(empty).toContain('—');
    expect(empty).not.toContain('NaN');
  });
});

describe('account menu panel', () => {
  it('keeps the separate Profile button', () => {
    const html = renderToStaticMarkup(
      <AccountMenuPanel address="0x1234567890abcdef1234567890abcdef12345678" signedInWith="Signed in with passkey" balance={null}
        copied={false} onCopy={() => {}} onDeposit={() => {}} onWithdraw={() => {}} onSignOut={() => {}} onNavigate={() => {}} />,
    );
    expect(html).toContain('href="/profile"');
    expect(html).toContain('Your profile');
  });
});

describe('sidebar active row', () => {
  it('has no sunken hover that would wash out the active pill', () => {
    const html = renderToStaticMarkup(<AppSidebarView pathname="/analytics" badges={{}} />);
    const tag = html.match(/<a[^>]*aria-current="page"[^>]*>/)?.[0] ?? '';
    expect(tag).toContain('bg-cta');
    expect(tag).not.toContain('hover:bg-sunken');
  });
});

describe('route fade key', () => {
  it('keeps one key across docs pages and changes between sections', async () => {
    const { sectionKey } = await import('@/components/layout/AppFrame');
    expect(sectionKey('/docs/contracts')).toBe(sectionKey('/docs/fees'));
    expect(sectionKey('/markets')).not.toBe(sectionKey('/market/0xabc'));
    expect(sectionKey('/portfolio')).toBe('/portfolio');
  });
});
