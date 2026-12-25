import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import AnalyticsView from '@/components/analytics/AnalyticsView';
import { TIPS } from '@/components/analytics/tips';
import type { Analytics, MarketResult } from '@/lib/analytics';

/** 25 December 2026, 14:00 UTC. */
const NOW = 1_798_207_200;
const TX = `0x${'a'.repeat(64)}`;

const result = (over: Partial<MarketResult> = {}): MarketResult => ({
  marketId: '0xm1', question: 'Will the Fed raise rates?', result: 'YES', sourceName: 'Federal Reserve', sourceUrl: 'https://www.federalreserve.gov/', rule: 'YES if the statement says so.',
  observed: null, closedAt: NOW - 200_000, finalAt: NOW - 100_000, secondsToFinal: 100_000, disputeSeconds: 86_400, disputed: false, proposedTx: TX, finalTx: TX,
  x: { yes: 0.9, right: true }, market: { yes: 0.898, right: true, trades: 1 }, ai: { yes: 0.45, right: false, agents: 4 }, ...over,
});

const data = (over: Partial<Analytics> = {}): Analytics => ({
  indexed: { block: 79_192_765, at: '2026-12-25T13:30:00.000Z' },
  markets: { total: 20, open: 16, waiting: 0, resolved: 4, cancelled: 0, fromX: 13, picks: 7 },
  trading: {
    usdc: 50, trades: 4, wallets: 4, marketsTraded: 1, byMarket: [{ marketId: '0xm1', question: 'Will the Fed raise rates?', usdc: 50, trades: 4, wallets: 4 }],
    byDay: [{ day: '2026-12-23', usdc: 10, trades: 1 }, { day: '2026-12-24', usdc: 0, trades: 0 }, { day: '2026-12-25', usdc: 40, trades: 3 }],
  },
  startingLiquidity: { usdc: 100, markets: 20 },
  money: { heldUsdc: 149.751242, owedUsdc: 149.751242, checked: 20, total: 20, short: 0 },
  results: [result()], medianSecondsToFinal: 100_000,
  record: { x: { right: 2, total: 2 }, market: { right: 2, total: 2 }, ai: { right: 2, total: 4 }, results: 4, allThree: 1 },
  live: {
    topics: [{ key: 'sports', label: 'Sports', count: 5 }, { key: 'crypto', label: 'Crypto', count: 4 }],
    next: [{ marketId: '0xm9', question: 'Will the minutes say it?', topic: 'Economics', label: 'X Intent', closeTime: NOW + 86_400 }], waiting: [],
  },
  olderPools: { totalMarkets: 1083, openMarkets: 41, dueMarkets: 41, resolvedMarkets: 1042, cancelledMarkets: 0, followPoolUsdc: 725, fadePoolUsdc: 486, poolValueUsdc: 1211.11, accuracyEligible: 0, accuracyCorrect: 0 },
  ...over,
});

const html = (over: Partial<Analytics> = {}, testnet = true) => renderToStaticMarkup(<AnalyticsView data={data(over)} now={NOW} networkName="Arc Testnet" explorer="https://explorer.test" testnet={testnet} />);
const TOOLTIP = /<button type="button" aria-describedby[\s\S]*?<\/button><span role="tooltip"[^>]*>[\s\S]*?<\/span>/g;
/** What a visitor reads without opening a tooltip: tooltips and tags out, spaces single. */
const words = (over: Partial<Analytics> = {}, testnet = true) => html(over, testnet).replace(TOOLTIP, ' ').replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

describe('order and structure', () => {
  it('goes from the summary to who was right, the proof, open markets, trading and the old pools', () => {
    const headings = [...html().matchAll(/<h2[^>]*>(.*?)<\/h2>/g)].map((m) => m[1].replace(/<[^>]+>/g, ''));
    expect(headings).toEqual(['Summary', 'Who was right?', 'How each market was settled', 'Open markets', 'Trading']);
    const text = html();
    expect(text.indexOf('First version of Probex')).toBeGreaterThan(text.indexOf('>Trading<'));
    expect(text.match(/<h1/g)).toHaveLength(1);
  });

  it('keeps the old pools and the definitions closed', () => {
    expect(html()).toMatch(/<details(?![^>]*\bopen\b)[^>]*>\s*<summary[^>]*>.*?First version of Probex/);
    expect(html()).not.toMatch(/<details[^>]*\sopen/);
  });

  it('gives every table a caption and row headers', () => {
    const tables = html().match(/<table[\s\S]*?<\/table>/g) ?? [];
    expect(tables.length).toBeGreaterThanOrEqual(3);
    for (const table of tables) { expect(table).toMatch(/<caption/); expect(table).toMatch(/scope="row"/); }
  });
});

describe('summary', () => {
  it('says what is there in plain words, with the age of the data', () => {
    expect(words()).toContain('20 markets so far. 16 are open and 4 have a final result.');
    expect(words()).toContain('Data from Arc Testnet, read 30 minutes ago');
    // The cards add to the sentence and do not repeat it.
    expect(words()).toContain('Questions from X 13 7 more are Probex picks');
    expect(words()).toContain('Disputed results 0 of 1');
    expect(words()).toMatch(/\$50\.00 test USDC 4 trades by 4 wallets/);
    expect(words()).toMatch(/\$149\.75 test USDC Covers all \$149\.75 owed/);
  });
  it('names markets that wait or were cancelled, and uses the singular', () => {
    expect(words({ markets: { total: 4, open: 1, waiting: 1, resolved: 1, cancelled: 1, fromX: 4, picks: 0 } })).toContain('4 markets so far. 1 is open, 1 is waiting for a result, 1 has a final result and 1 was cancelled.');
    expect(words({ markets: { total: 0, open: 0, waiting: 0, resolved: 0, cancelled: 0, fromX: 0, picks: 0 } })).toContain('No markets yet.');
  });
  it('has no dispute count before the first result', () => {
    expect(words({ results: [] })).toContain('Disputed results None yet');
  });
  it('shows unknown as unknown', () => {
    const text = words({ indexed: null, trading: null, startingLiquidity: null, money: null });
    expect(text).toContain('not read yet');
    expect(text.match(/Unknown/g)?.length).toBeGreaterThanOrEqual(2);
    expect(text).not.toContain('$0.00');
  });
  it('does not hide a market that holds too little or was not checked', () => {
    expect(words({ money: { heldUsdc: 10, owedUsdc: 12, checked: 20, total: 20, short: 1 } })).toContain('1 market holds less than it owes');
    expect(words({ money: { heldUsdc: 10, owedUsdc: 10, checked: 18, total: 20, short: 0 } })).toContain('18 of 20 markets checked');
  });
  it('says test USDC only on testnet', () => {
    expect(words({}, false)).not.toContain('test USDC');
  });
});

describe('who was right', () => {
  it('gives counts, never a percentage of right calls, while the sample is small', () => {
    const text = words();
    expect(text).toContain('2 of 4');
    expect(text).toContain('Only 4 results so far. That is far too few to say who forecasts best.');
    expect(text).toContain('All three had a reading on only 1 of these markets');
    expect(text).not.toMatch(/50% right/);
  });
  it('adds the percentage from ten results on', () => {
    const score = { right: 9, total: 12 };
    expect(words({ record: { x: score, market: score, ai: score, results: 12, allThree: 12 } })).toContain('75% right');
  });
  it('shows each reading with right or wrong in words, and why one is missing', () => {
    const text = words({ results: [result({ x: null, market: null })] });
    expect(text).toMatch(/45% wrong/);
    expect(text).toContain('No reading');
    expect(text).toContain('No trades');
    expect(words({ results: [result({ ai: null })] })).toContain('No forecast');
  });
  it('says there is nothing to judge without results', () => {
    const none = { right: 0, total: 0 };
    const text = words({ results: [], medianSecondsToFinal: null, record: { x: none, market: none, ai: none, results: 0, allThree: 0 } });
    expect(text).toContain('No market has a final result yet');
    expect(text).not.toContain('0 of 0');
  });
  it('says the AI record is unknown when the forecasts could not be read', () => {
    const text = words({ record: { ...data().record, ai: null }, results: [result({ ai: null })] });
    expect(text).toMatch(/The AI .*?Unknown/);
    expect(text).not.toContain('No forecast');
  });
  it('leaves cancelled markets out of the readings', () => {
    const page = html({ results: [result({ result: 'CANCELLED', question: 'Cancelled one?', x: null, market: null, ai: null }), result()] });
    const readings = page.match(/<table[\s\S]*?<\/table>/)?.[0] ?? '';
    expect(readings).not.toContain('Cancelled one?');
  });
});

describe('settlement proof', () => {
  it('links the source and both transactions and gives the times', () => {
    const page = html();
    expect(page).toContain('href="https://www.federalreserve.gov/"');
    expect(page.split(`href="https://explorer.test/tx/${TX}"`)).toHaveLength(3);
    expect(words()).toContain('1 day 3 hours');
    expect(words()).toContain('Nobody disputed it');
    expect(words()).toContain('YES if the statement says so.');
  });
  it('shows a saved price, and an unknown time as unknown', () => {
    expect(words({ results: [result({ observed: { provider: 'coingecko', value: '45120.5', at: null } })] })).toContain('$45,120.50');
    expect(words({ results: [result({ finalAt: null, secondsToFinal: null, finalTx: null })], medianSecondsToFinal: null })).toMatch(/Close to final Unknown/);
  });
  it('folds results after the sixth', () => {
    const many = Array.from({ length: 8 }, (_, i) => result({ marketId: `0x${i}`, question: `Question ${i}?` }));
    expect(words({ results: many })).toContain('Show 2 older results');
  });
});

describe('open markets and trading', () => {
  it('lists topics, what closes next and what waits', () => {
    const text = words();
    expect(text).toMatch(/Sports 5/);
    expect(text).toContain('Will the minutes say it?');
    expect(text).not.toContain('Waiting for a result');
    expect(words({ live: { ...data().live, waiting: [{ marketId: '0xw', question: 'Did it happen?', topic: 'Sports', label: null, closeTime: NOW - 60 }] } })).toMatch(/Waiting for a result.*Did it happen\?/);
  });
  it('draws the chart from two days with trades on, and writes a sentence before that', () => {
    expect(html()).toContain('role="img"');
    const one = html({ trading: { ...data().trading!, byDay: [{ day: '2026-12-24', usdc: 50, trades: 4 }, { day: '2026-12-25', usdc: 0, trades: 0 }] } });
    expect(one).not.toContain('role="img"');
    expect(one).toContain('A chart appears here after trades on two different days');
  });
  it('says so when the days could not be read or nobody traded', () => {
    expect(words({ trading: { ...data().trading!, byDay: null } })).toContain('The dates of the trades could not be read from Arc just now');
    expect(words({ trading: { usdc: 0, trades: 0, wallets: 0, marketsTraded: 0, byMarket: [], byDay: [] } })).toContain('Nobody has traded yet');
  });
  it('keeps the starting liquidity apart from trading', () => {
    expect(words()).toContain('Probex put $100.00 test USDC into 20 markets as starting liquidity. That is not trading and is not counted in it.');
  });
});

describe('old pools', () => {
  it('shows their totals apart, or that they could not be read', () => {
    expect(words()).toMatch(/1,083/);
    expect(words({ olderPools: null })).toContain('These totals could not be read just now');
  });
});

describe('information tooltips', () => {
  const names = (page: string) => [...page.matchAll(/<button type="button" aria-describedby[\s\S]*?<span class="sr-only">About (.*?)<\/span><\/button>/g)].map((m) => m[1]);
  const priced = result({ marketId: '0xm2', observed: { provider: 'coingecko', value: '45120.5', at: null } });

  it('sit beside these labels, and the four settlement labels have them on the first market only', () => {
    expect(names(html({ results: [result(), priced, result({ marketId: '0xm3' })] }))).toEqual([
      'Last read', 'Questions from X', 'Disputed results', 'Traded', 'Held for payouts', 'Who was right?', 'X', 'The market', 'The AI',
      'Closed', 'Close to final', 'Time to dispute', 'On Arc', 'Price read', 'Open markets', 'USDC traded per day', 'Wallets', 'First version of Probex',
    ]);
  });
  it('are described by the text the definitions repeat, so nothing exists only in a tooltip', () => {
    const page = html({ results: [priced] });
    const list = page.slice(page.indexOf('How these numbers are counted'));
    for (const { label, text } of Object.values(TIPS)) {
      const shown = text.replace(/'/g, '&#x27;');
      expect(page.split(`class="hidden">${shown}</span>`), label).toHaveLength(2);
      expect(list, label).toContain(shown);
    }
  });
  it('are no part of the name of a heading, a column or a fold', () => {
    for (const [, inside] of html().matchAll(/<(?:h1|h2|h3|summary)[^>]*>([\s\S]*?)<\/(?:h1|h2|h3|summary)>/g)) expect(inside).not.toContain('role="tooltip"');
    expect(html()).toMatch(/<th scope="col" class="[^"]*" aria-label="Wallets">/);
  });
});
