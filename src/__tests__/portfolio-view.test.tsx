import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { SerializableMarket } from '@/lib/types';

vi.mock('@/hooks/useMarketClaim', () => ({
  claimLabel: (claim: { kind: string; payoutRaw: string }) => `${claim.kind === 'voided' ? 'Claim refund' : 'Claim'} $${(Number(claim.payoutRaw) / 1e6).toFixed(2)}`,
}));
const { MarketRow } = await import('@/components/markets/MarketRow');
const { centsOf, factsOf, marketStatusText } = await import('@/lib/market-facts');
const { default: HistoryList } = await import('@/app/portfolio/HistoryList');
const { default: PositionsTable } = await import('@/app/portfolio/PositionsTable');

const NOW = 1_800_000_000;
const market = (over: Partial<SerializableMarket> = {}): SerializableMarket => ({
  marketId: `0x${'1'.repeat(64)}`, protocolVersion: 2, category: 'ECONOMICS', question: 'Will the Fed cut rates?', resolutionTime: NOW + 5 * 86_400 + 3 * 3_600,
  followPool: '20000000', fadePool: '0', resolved: false, outcome: 'PENDING', status: 'OPEN', ...over,
} as SerializableMarket);
/** Every piece of text a reader sees, in order. */
const text = (html: string) => html.replace(/<[^>]+>/g, '\n').replace(/&#x27;/g, "'").split('\n').map((t) => t.trim()).filter(Boolean);
const nothing = () => undefined;

describe('the Portfolio says what the Markets page says', () => {
  it.each<[string, Partial<SerializableMarket>, string | null, string]>([
    ['open', {}, null, 'Closes in 5d 3h'],
    ['closed by the clock', { resolutionTime: NOW - 60 }, 'Pending resolution', 'Awaiting result'],
    ['closed on chain', { status: 'PENDING_RESOLUTION' }, 'Pending resolution', 'Awaiting result'],
    ['closed early', { status: 'CLOSED' }, 'Closed', 'Closed'],
    ['resolved YES', { resolved: true, status: 'RESOLVED', outcome: 'FOLLOW' }, 'Resolved', 'YES won'],
    ['resolved NO against the AI', { resolved: true, status: 'RESOLVED', outcome: 'FADE', analysis: { prediction: 'YES' } as never }, 'Resolved', 'NO won'],
    ['resolved NO as the AI said', { resolved: true, status: 'RESOLVED', outcome: 'FOLLOW', analysis: { prediction: 'NO' } as never }, 'Resolved', 'NO won'],
    ['cancelled', { resolved: true, status: 'VOIDED', outcome: 'CANCELLED' }, 'Cancelled', 'Settled'],
  ])('%s', (_name, over, label, time) => {
    const m = market(over);
    expect(marketStatusText(factsOf(m), NOW)).toMatchObject({ label, time });
    const row = text(renderToStaticMarkup(<MarketRow market={m} onFollow={nothing} onFade={nothing} now={NOW} v2YesPrice={0.625} />));
    expect(row).toContain(time);
    if (label) expect(row).toContain(label);
    expect(row).toContain(factsOf(m).question);
    expect(row).toContain(factsOf(m).category.toLowerCase());
  });

  it('writes the same price, and the two sides add up to 100', () => {
    const row = renderToStaticMarkup(<MarketRow market={market()} onFollow={nothing} onFade={nothing} now={NOW} v2YesPrice={0.625} expanded />);
    expect(row).toContain(`Buy YES ${centsOf(0.625, 'YES')}`);
    expect(row).toContain(`Buy NO ${centsOf(0.625, 'NO')}`);
    expect([centsOf(0.625, 'YES'), centsOf(0.625, 'NO'), centsOf(null, 'YES'), centsOf(7, 'YES')]).toEqual(['63¢', '37¢', null, null]);
  });
});

const facts = factsOf(market({ resolved: true, status: 'RESOLVED', outcome: 'FOLLOW' }));
const base = {
  marketId: 'm', marketAddress: '0x1', side: 'YES' as const,
  sides: [{ token: 'YES' as const, boughtRaw: '13266830', heldRaw: '13266830', paidRaw: '10000000', avgPriceMicro: '753759' }],
  result: 'YES' as const, paidRaw: '10000000', receivedRaw: '0', valueRaw: '13266830', pnlRaw: '3266830', final: true, known: true,
  firstAt: 1_796_810_521, lastAt: 1_796_810_521, lastBlock: 1, facts,
  trades: [{ kind: 'buy' as const, side: 'YES' as const, tokensRaw: '13266830', usdcRaw: '10000000', hash: `0x${'a'.repeat(64)}`, block: 1, at: 1_796_810_521 }],
};
const claim = { kind: 'winning' as const, payoutRaw: '13266830', yesRaw: '0', noRaw: '0', amountRaw: '13266830' };
const list = (entry: object, item: object | null = null) => text(renderToStaticMarkup(
  <HistoryList entries={[{ ...base, ...entry } as never]} explorer="https://explorer.test" now={NOW} claimOf={() => item as never} onClaim={nothing} busy={() => false} ready />,
));

describe('a market in the history', () => {
  it('won: result, shares, average, paid, profit, date, transactions and one claim button', () => {
    const shown = list({ status: 'won' }, { claim }).join('|');
    for (const part of ['Will the Fed cut rates?', '|Won|', 'You won: the result is YES. $13.27 is ready to claim.', '|Claim $13.27|', '|13.27|', '|75¢|', '|$10.00|', '|$0.00|', '+$3.27', '1 transaction', 'Transaction', 'at 75¢']) {
      expect(shown).toContain(part);
    }
    expect(shown).toMatch(/Dec \d+, 2026/);
    expect(shown.match(/Claim \$/g)).toHaveLength(1);
  });

  it('lost: says so plainly and has no button', () => {
    const shown = list({ status: 'lost', result: 'NO', valueRaw: '0', pnlRaw: '-10000000' }).join('|');
    expect(shown).toContain('|Lost|');
    expect(shown).toContain('You lost: the result is NO, so your YES shares pay nothing.');
    expect(shown).not.toMatch(/Claim/);
    expect(shown).toContain('−$10.00');
  });

  it('claimed: what was paid out, even when the cost is unknown', () => {
    const trades = [...base.trades, { ...base.trades[0], kind: 'claim', usdcRaw: '13266830' }];
    expect(list({ status: 'claimed', trades })).toContain('You won and claimed $13.27.');
    const unknown = list({
      status: 'claimed', trades, known: false, paidRaw: null, receivedRaw: null, pnlRaw: null, sides: [{ ...base.sides[0], paidRaw: null, avgPriceMicro: null }],
    });
    expect(unknown.filter((t) => t === 'Unknown')).toHaveLength(4);
    expect(unknown).not.toContain('$0.00');
  });

  it('sold before the result still shows the result', () => {
    expect(list({ status: 'sold', result: 'NO' })).toContain('You sold your shares before the result, which was NO.');
  });
});

describe('an open position', () => {
  const position = {
    marketId: 'm', marketAddress: '0x1', question: 'Will the Fed cut rates?', stage: 'trading', outcome: null, disputeDeadline: null, closeTime: NOW,
    yesPriceMicro: '625000', claim: null, no: null, facts: factsOf(market()),
    yes: { tokensRaw: '10000000', valueRaw: '6250000', costRaw: null, pnlRaw: null, avgPriceMicro: null },
  };
  const table = (over: object, item: object | null = null) => text(renderToStaticMarkup(
    <PositionsTable positions={[{ ...position, ...over } as never]} now={NOW} claimOf={() => item as never} onClaim={nothing} busy={() => false} ready />,
  ));

  it('has the time left, the price and the value; an unknown cost is unknown', () => {
    const shown = table({});
    for (const part of ['economics', 'Closes in 5d 3h', '63¢', '$6.25']) expect(shown).toContain(part);
    expect(shown.filter((t) => t === 'Unknown')).toHaveLength(2);
  });

  it('says until when a proposed result can be disputed', () => {
    expect(table({ stage: 'proposed', disputeDeadline: NOW + 60 }).join(' ')).toMatch(/Result proposed\. It can be disputed until .* UTC/);
  });

  it('gives the claim button only where the chain allows a claim', () => {
    // Once under the market name for phones, once in the last column for wider screens; only one is visible.
    expect(table({ stage: 'resolved', outcome: 'YES', claim }, { claim }).filter((t) => t === 'Claim $13.27')).toHaveLength(2);
    expect(table({ stage: 'resolved', outcome: 'NO' }).join(' ')).toMatch(/pay nothing/);
  });
});

describe('one after-trade step for every trade', () => {
  it.each(['src/components/markets/ExternalV2PositionModal.tsx', 'src/components/markets/SellPositionModal.tsx', 'src/hooks/useMarketClaim.ts'])(
    '%s has the trade saved and everything refreshed', (file) => { expect(readFileSync(file, 'utf8')).toMatch(/useAfterTrade\(\)/); },
  );
});
