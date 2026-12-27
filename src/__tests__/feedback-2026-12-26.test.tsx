import { readdirSync, readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PayoutPreview, payoutFor } from '@/components/markets/PayoutPreview';
import { TrackRecordNote } from '@/components/signals/SignalIntelligence';
import { aiRecordText } from '@/lib/market-scale';
import { buildTimelineSteps } from '@/lib/market-timeline';
import { THEME_INIT_SCRIPT } from '@/lib/design/theme';
import { protocolFeeForInput, quoteV2ExactInput } from '@/lib/v2-market-math';
import nextConfig from '../../next.config.mjs';

/** What the first person who tried the live site found on 26 December 2026. Each part keeps one point from coming back. */
const words = (html: string) => html.replace(/<!-- -->/g, '').replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ').trim();
const read = (f: string) => readFileSync(f, 'utf8');

/** ArcSignalRouterV2_1.quoteBuy on a pool with 5 YES and 5 NO. */
const quote = (usdcIn: bigint) => {
  const pairs = usdcIn * 10_000n / 10_050n;
  return pairs + quoteV2ExactInput({ amountIn: pairs, reserveIn: 5_000_000n, reserveOut: 5_000_000n, protocolFeeBps: 0n, lpFeeBps: 100n });
};

describe('the payout before the trade box opens', () => {
  const show = (over: object = {}) => words(renderToStaticMarkup(
    <PayoutPreview amount={10} onAmount={() => {}} tokens={{ YES: quote(10_000_000n), NO: quote(10_000_000n) }} yesPrice={0.5} fees={{ protocolBps: 50, poolBps: 100 }} failed={false} {...over} />,
  ));

  it('is what the trade box gives: 10 USDC at 50 cents in a 5 USDC pool pays 13.27, which is 1.33x and not 2x', () => {
    expect(quote(10_000_000n)).toBeGreaterThan(13_260_000n);
    expect(payoutFor(quote(10_000_000n), 10)).toEqual({ usdc: '13.27', multiple: '1.33x' });
    const shown = show();
    expect(shown.match(/13\.27 USDC/g)).toHaveLength(2);
    expect(shown.match(/1\.33x/g)).toHaveLength(2);
    expect(shown).not.toMatch(/2\.00x|2x/);
  });

  it('says why it is less than the price suggests, only when the trade really moves the price', () => {
    expect(show()).toContain('10 USDC is a lot for this small market, so you pay about 75¢ a share instead of 50¢.');
    const deep = 10_000_000n * 2n - 200_000n;
    expect(show({ tokens: { YES: deep, NO: deep } })).not.toContain('a lot for this');
  });

  it('names both fees in plain words', () => {
    expect(show()).toContain('Fees are included: 0.5% for Probex and 1% for the pool.');
    expect(show()).not.toMatch(/bps/i);
  });

  it('never makes up a number while the price loads or when Arc does not answer', () => {
    expect(show({ tokens: null })).toContain('Loading');
    expect(show({ tokens: null })).not.toMatch(/\d\.\d\dx/);
    expect(show({ tokens: null, failed: true })).toContain('could not be read');
  });

  it('uses the protocol fee of the contract', () => {
    expect(protocolFeeForInput(10_000_000n, 50n)).toBe(50_000n);
    expect(read('src/app/market/[id]/MarketDetailClient.tsx')).toMatch(/marketProtocolFee/);
  });
});

describe('one AI record everywhere', () => {
  it('reads the same in the Markets page and on a market: the score of the Analytics page', () => {
    expect(aiRecordText({ right: 2, total: 4 })).toEqual({ value: '2 of 4', note: 'finished markets called right. Too few to judge yet.' });
    expect(aiRecordText({ right: 15, total: 24 })).toEqual({ value: '15 of 24', note: 'finished markets called right.' });
    expect(aiRecordText({ right: 0, total: 0 })).toBeNull();
    expect(words(renderToStaticMarkup(<TrackRecordNote record={{ right: 2, total: 4 }} />))).toContain('AI track record: 2 of 4 finished markets called right.');
  });

  it('has one source: nothing else counts right answers for a page', () => {
    for (const f of (readdirSync('src', { recursive: true }) as string[]).map((x) => `src/${x.replace(/\\/g, '/')}`)) {
      if (!/\.tsx?$/.test(f) || f.includes('__tests__')) continue;
      expect(read(f), f).not.toMatch(/accuracyPercent|accuracySampleSize|fetch\('\/api\/ai\/leaderboard/);
    }
  });

  it('forwards the old per-agent page to Analytics', async () => {
    expect(await nextConfig("").redirects!()).toContainEqual({ source: '/ai-leaderboard', destination: '/analytics', permanent: false });
  });
});

describe('words a new visitor understands', () => {
  it('the market page has no trader or oracle jargon outside "Proof and contracts"', () => {
    const page = read('src/app/market/[id]/MarketDetailClient.tsx');
    const shown = page.slice(0, page.indexOf('<details id="proof"'));
    for (const word of ['bps`', 'oracle resolution', 'AMM Liquidity', 'YES reserve', 'MarketProbabilityChart', 'QuickFollowAi']) expect(shown, word).not.toContain(word);
    const steps = buildTimelineSteps({ resolutionTime: 2_000, resolved: false, now: 1_000, tradingCutoff: 3600, livenessSeconds: 21_600 });
    expect(steps.map((s) => `${s.title} ${s.desc}`).join(' ')).not.toMatch(/AMM|collateral|void window|liveness|redeem|operator/i);
  });
});

describe('one look for the whole site', () => {
  it('home and app start in the same theme', () => {
    const run = (pathname: string) => {
      const on = new Set<string>();
      const documentElement = { classList: { toggle: (c: string, yes: boolean) => (yes ? on.add(c) : on.delete(c)) }, setAttribute: () => {} };
      new Function('document', 'localStorage', 'matchMedia', 'location', THEME_INIT_SCRIPT)({ documentElement }, { getItem: () => null }, () => ({ matches: false }), { pathname });
      return on.has('dark');
    };
    expect(run('/')).toBe(run('/markets'));
    expect(read('src/components/ui/useTheme.ts')).not.toMatch(/=== '\/'/);
  });
});
