import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TESTNET_BANNER_TEXT } from '@/lib/testnet-banner';
import { TestnetBannerView } from '@/components/layout/TestnetBanner';

describe('testnet banner', () => {
  it('says what this network is, and nothing about mainnet that is not true any more', () => {
    expect(TESTNET_BANNER_TEXT).toBe(
      'This is Arc Testnet with test USDC, which has no real value.',
    );
    expect(TESTNET_BANNER_TEXT).not.toMatch(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u);
  });

  it('renders the text in a status region', () => {
    const html = renderToStaticMarkup(createElement(TestnetBannerView));
    expect(html).toContain('role="status"');
    expect(html).toContain(TESTNET_BANNER_TEXT);
  });
});
