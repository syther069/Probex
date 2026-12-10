import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import MarketHeader from '@/app/market/[id]/sections/MarketHeader';
import PriceBlock from '@/app/market/[id]/sections/PriceBlock';
import ForecastSection from '@/app/market/[id]/sections/ForecastSection';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MarketResearch } from '@/app/market/[id]/sections/ResearchSection';
import { AskGrokMessage } from '@/components/markets/AskGrok';
import TradePanel from '@/components/markets/TradePanel';
import MobileTradeBar from '@/components/markets/MobileTradeBar';

const LONG_TITLE = 'Will the European Central Bank announce a cut to its main refinancing operations rate of at least 25 basis points at the March 2027 meeting?';

describe('market header', () => {
  it('wraps a 140-character title instead of fixing its width', () => {
    expect(LONG_TITLE.length).toBeGreaterThanOrEqual(140);
    const html = renderToStaticMarkup(
      <MarketHeader title={LONG_TITLE} category="economics" chips={null} status={{ label: 'Open', tone: 'success' }} closes={null} actions={null} />,
    );
    const h1 = html.match(/<h1[^>]*>/)?.[0] ?? '';
    expect(h1).toContain('break-words');
    expect(h1).not.toMatch(/\bw-\[|max-w-\[\d+px\]|truncate/);
    expect(html).toContain(LONG_TITLE);
  });
});

describe('price block', () => {
  it('shows dashes for missing numbers and never NaN', () => {
    const html = renderToStaticMarkup(<PriceBlock aiPick={null} agreement={null} forecast={null} priceLabel="Market price" price={null} liquidity={null} />);
    expect(html).not.toContain('NaN');
    expect(html.match(/—/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it('renders the AI forecast in the AI color', () => {
    const html = renderToStaticMarkup(<PriceBlock aiPick="YES" agreement="3 of 4 agents agree" forecast="56% YES" priceLabel="Market price" price="52c" liquidity="$5.00" />);
    expect(html).toMatch(/text-ai[^"]*"[^>]*>[\s\S]*56% YES/);
  });
});

describe('forecast section', () => {
  it('shows an empty state when there is no forecast', () => {
    const html = renderToStaticMarkup(<ForecastSection forecast={null} marketYes={null}>{null}</ForecastSection>);
    expect(html).toContain('No AI forecast for this market yet.');
    expect(html).not.toContain('NaN');
  });

  it('states the gap between the AI forecast and the market price', () => {
    const html = renderToStaticMarkup(<ForecastSection forecast={0.62} marketYes={0.55}>{null}</ForecastSection>);
    expect(html).toContain('62%');
    expect(html).toContain('7 points above the market');
  });
});

describe('research section', () => {
  it('wraps a 2,000-character Grok answer and keeps a readable measure', () => {
    const answer = 'word '.repeat(400).trim();
    const html = renderToStaticMarkup(<AskGrokMessage message={{ id: 1, role: 'assistant', content: answer, citations: [], state: 'done' }} />);
    expect(html).toMatch(/class="[^"]*break-words[^"]*"[^>]*>word word/);
    expect(html).toContain('max-w-[70ch] min-w-0');
    expect(html).toMatch(/text-ai[^"]*"[^>]*>Grok</);
  });

  it('lets a long unbroken question wrap inside its bubble', () => {
    const html = renderToStaticMarkup(<AskGrokMessage message={{ id: 2, role: 'user', content: '0x'.padEnd(140, 'a'), citations: [], state: 'done' }} />);
    expect(html).toMatch(/class="[^"]*min-w-0[^"]*break-words[^"]*"[^>]*>0xa/);
  });

  it('does not advertise Ask Grok when it is turned off', () => {
    const client = new QueryClient();
    const render = (el: React.ReactElement) => renderToStaticMarkup(<QueryClientProvider client={client}>{el}</QueryClientProvider>);
    const off = render(<MarketResearch askGrok={false} isOpen={false} marketId="m" yesPrice={0.5} />);
    expect(off).not.toContain('Ask Grok');
    expect(off).not.toContain('id="research"');
    expect(render(<MarketResearch askGrok={false} isOpen marketId="m" yesPrice={0.5} />)).toBe('');
    const on = render(<MarketResearch askGrok isOpen marketId="m" yesPrice={0.5} />);
    expect(on).toContain('id="research"');
    expect(on).toContain('Research with Grok');
  });
});

describe('trade panel', () => {
  it('asks a signed-out visitor to sign in', () => {
    const onSignIn = vi.fn();
    const html = renderToStaticMarkup(<TradePanel title="Trade" needsSignIn onSignIn={onSignIn}>{null}</TradePanel>);
    expect(html).toContain('Sign in to trade');
  });

  it('shows the trade controls when signed in', () => {
    const html = renderToStaticMarkup(<TradePanel title="Trade" needsSignIn={false} onSignIn={() => {}}><button type="button">Buy YES</button></TradePanel>);
    expect(html).toContain('Buy YES');
    expect(html).not.toContain('Sign in to trade');
  });
});

describe('mobile trade bar', () => {
  it('shows YES and NO prices and a Trade button', () => {
    const html = renderToStaticMarkup(<MobileTradeBar yes="52c" no="48c" onOpen={() => {}} />);
    expect(html).toContain('YES');
    expect(html).toContain('52c');
    expect(html).toContain('48c');
    expect(html).toContain('Trade');
  });

  it('shows dashes when prices are unknown', () => {
    const html = renderToStaticMarkup(<MobileTradeBar yes={null} no={null} onOpen={() => {}} />);
    expect(html.match(/—/g)?.length).toBe(2);
  });
});
