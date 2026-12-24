import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { useGlobalTime } from '@/hooks/useGlobalTime';
import { MarketRow } from '@/components/markets/MarketRow';
import type { SerializableMarket } from '@/lib/markets';

const START = Date.UTC(2026, 11, 23, 12, 0, 0);
const src = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

function Clock({ renderedAt }: { renderedAt?: number }) {
  return <>{useGlobalTime(renderedAt)}</>;
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(START); });
afterEach(() => vi.useRealTimers());

describe('countdown clock on the server', () => {
  it('uses the time the page was rendered, so the browser starts from the same number', () => {
    expect(renderToStaticMarkup(<Clock renderedAt={1_700_000_000} />)).toBe('1700000000');
  });

  it('does not freeze at the time the server process started', () => {
    vi.setSystemTime(START + 5 * 3_600_000);
    expect(renderToStaticMarkup(<Clock />)).toBe(String(START / 1000 + 5 * 3600));
  });

  it('gives each market row the time its list was rendered', () => {
    const market = {
      marketId: 'm1', category: 'CRYPTO', question: 'Will it?', resolutionTime: START / 1000 + 32 * 60,
      resolved: false, outcome: 'PENDING', status: 'OPEN', protocolVersion: 1, followPool: '0', fadePool: '0',
    } as unknown as SerializableMarket;
    vi.setSystemTime(START + 90_000);
    const html = renderToStaticMarkup(<MarketRow market={market} now={START / 1000} onFollow={() => {}} onFade={() => {}} />);
    expect(html).toContain('Closes in 32m');
  });

  it('is handed down by both pages', () => {
    expect(src('app/market/[id]/page.tsx')).toMatch(/<MarketDetailClient[^>]*renderedAt=/);
    expect(src('app/markets/page.tsx')).toMatch(/<MarketsClient[\s\S]*?renderedAt=/);
  });
});

describe('docs menu on phones', () => {
  it('opens in the page body, so the blurred docs bar cannot trap it', () => {
    expect(src('components/docs/DocsMobileMenu.tsx')).toMatch(/open \? createPortal\([\s\S]*document\.body/);
  });
});
