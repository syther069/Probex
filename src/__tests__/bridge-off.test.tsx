import { readdirSync, readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.mock('@/app/support/SupportForm', () => ({ default: () => null }));
import SupportPage from '@/app/support/page';
import Footer from '@/components/layout/Footer';
import { WalletMenuPanel } from '@/components/wallet/WalletMenuPanel';
import { BRIDGE_ENABLED, FAUCET_URL } from '@/lib/links';

const files = (readdirSync('src', { recursive: true }) as string[]).map((f) => `src/${f.replace(/\\/g, '/')}`)
  .filter((f) => /\.tsx?$/.test(f) && !f.includes('__tests__')).map((f) => [f, readFileSync(f, 'utf8')] as const);

describe('the USDC bridge is off', () => {
  it('has one switch, and every part that opens the bridge asks it', () => {
    expect(BRIDGE_ENABLED).toBe(false);
    const opens = files.filter(([, code]) => code.includes('loadFundUSDCModal()'));
    expect(opens.length).toBeGreaterThan(0);
    for (const [file, code] of opens) expect(code, file).toContain('BRIDGE_ENABLED');
  });

  it('the wallet menu still leads to free test USDC', () => {
    const menu = (extra: object) => renderToStaticMarkup(<WalletMenuPanel address="0x1234567890abcdef1234567890abcdef12345678" network="Arc Testnet"
      balance={null} copied={false} onCopy={() => {}} onDisconnect={() => {}} onNavigate={() => {}} {...extra} />);
    expect(menu({ getUsdcHref: FAUCET_URL })).toMatch(/<a[^>]*href="https:\/\/faucet\.circle\.com"[^>]*>[\s\S]*Get USDC/);
    expect(menu({})).not.toContain('Get USDC');
  });
});

describe('support, footer and markets list', () => {
  it('the support page gives real ways to get help', () => {
    const html = renderToStaticMarkup(<SupportPage />);
    expect(html).not.toMatch(/coming soon/i);
    for (const href of ['https://github.com/syther069/Probex/issues', 'https://x.com/theprobex', '/docs/faq', '/docs/disputes-and-voids', '/docs/fair-play']) expect(html).toContain(`href="${href}"`);
    expect(html).toMatch(/seed phrase/);
  });

  it('the footer leads to the rules, not to the paper about the first version', () => {
    const html = renderToStaticMarkup(<Footer />);
    expect(html).toContain('href="/docs/rules"');
    expect(html).toContain('href="https://x.com/theprobex"');
    expect(html).not.toContain('/whitepaper');
  });

  it('no page names the old X account', () => {
    for (const [file, code] of files) expect(code, file).not.toMatch(/x\.com\/ArcSignal|@ArcSignal_/i);
  });

  it('the markets list has no second search box beside the one in the header', () => {
    expect(readFileSync('src/app/markets/MarketsClient.tsx', 'utf8')).not.toMatch(/type="search"|Filter by question/);
  });
});
