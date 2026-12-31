import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import Footer from '@/components/layout/Footer';

const footer = (network: string, flag: string) => {
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', network); vi.stubEnv('NEXT_PUBLIC_NETWORK_SWITCH', flag);
  return renderToStaticMarkup(<Footer />).replace(/<!-- -->/g, '');
};
afterEach(() => vi.unstubAllEnvs());

describe('the footer', () => {
  it('says the network of the visitor: it is on pages that are made once for everybody, so it has both and the page shows one', () => {
    const html = footer('testnet', 'true');
    expect(html).toMatch(/<span data-only-network="testnet">[^<]*Arc Testnet[^<]*Test USDC has no real value\./);
    expect(html).toMatch(/<span data-only-network="mainnet">[^<]*Arc mainnet[^<]*real USDC/);
    expect(html).toContain('<span data-only-network="testnet">Arc Testnet · Chain 5042002</span>');
    expect(html).toContain('<span data-only-network="mainnet">Arc mainnet · Chain 5042</span>');
  });

  it('says only the network of the build while the switch is off', () => {
    const html = footer('testnet', 'false');
    expect(html).not.toContain('data-only-network');
    expect(html).toContain('Prediction markets on Arc Testnet with AI forecasts you can check against the price. Test USDC has no real value.');
    expect(html).toContain('Arc Testnet · Chain 5042002');
    expect(html).not.toContain('mainnet');
  });
});
