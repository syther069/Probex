import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TESTNET_BANNER_TEXT, shouldShowTestnetBanner } from '@/lib/testnet-banner';
import { TestnetBannerView } from '@/components/layout/TestnetBanner';

describe('testnet banner', () => {
  it('says what the owner approved, plainly', () => {
    expect(TESTNET_BANNER_TEXT).toBe(
      'Probex runs on Arc Testnet with test USDC, which has no real value. Mainnet comes after the contracts are audited.',
    );
    expect(TESTNET_BANNER_TEXT).not.toMatch(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u);
  });

  it('shows on public pages and hides on ops pages', () => {
    for (const p of ['/', '/markets', '/market/0xabc', '/docs', '/docs/guide', '/portfolio', '/terms']) {
      expect(shouldShowTestnetBanner(p)).toBe(true);
    }
    for (const p of ['/ops', '/ops/intents', '/ops/drafts/1']) expect(shouldShowTestnetBanner(p)).toBe(false);
  });

  it('does not treat a public path that merely starts with "ops" as ops', () => {
    expect(shouldShowTestnetBanner('/opsy')).toBe(true);
  });

  it('renders the text in a status region', () => {
    const html = renderToStaticMarkup(createElement(TestnetBannerView));
    expect(html).toContain('role="status"');
    expect(html).toContain(TESTNET_BANNER_TEXT);
  });
});
