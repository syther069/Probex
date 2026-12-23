import { formatUsdc } from './v2-trade-ui';

/** What the review step says before the wallet opens: the amounts, the network, the fee, and how the money is won or lost. */
export type Review = { rows: [string, string][]; note: string; button: string };

export function tradeReview(i: {
  action: 'buy' | 'sell' | 'merge'; token: 'YES' | 'NO'; amount: bigint; out: bigint; min: bigint; unit: string; network: string; testnet: boolean;
}): Review {
  const usdc = (v: bigint) => formatUsdc(v, i.unit);
  const tokens = (v: bigint) => formatUsdc(v, i.token);
  // A promise is never rounded up.
  const atLeast = i.min - i.min % 10_000n;
  const end: [string, string][] = [['Network', i.network], ['Network fee', 'Extra, usually about 0.01 USDC']];
  if (i.action === 'buy') {
    return {
      rows: [['You pay', usdc(i.amount)], ['You get about', tokens(i.out)], ['You get at least', tokens(atLeast)], [`If ${i.token} wins`, `about ${usdc(i.out)}`], [`If ${i.token} loses`, usdc(0n)], ...end],
      note: `${i.testnet ? 'This is test USDC.' : 'This is real money.'} The result follows the rules on this market's page. If the market is cancelled, each YES or NO token pays 0.50 USDC, which can be less than you paid.`,
      button: `Buy ${i.token} for ${usdc(i.amount)}`,
    };
  }
  if (i.action === 'sell') {
    return {
      rows: [['You sell', tokens(i.amount)], ['You get about', usdc(i.out)], ['You get at least', usdc(atLeast)], ...end],
      note: `Your wallet may ask twice: once to approve exactly these ${i.token} tokens, and once to sell them. After the sale you no longer win or lose with them.`,
      button: `Sell for about ${usdc(i.out)}`,
    };
  }
  return {
    rows: [['You give', formatUsdc(i.amount, 'YES')], ['and', formatUsdc(i.amount, 'NO')], ['You get exactly', usdc(i.out)], ...end],
    note: 'One YES and one NO are always worth 1 USDC together, so there is no trading fee.',
    button: `Get ${usdc(i.out)} back`,
  };
}

/** marketState, outcome and tradingOpen of a V3 market as the page uses them, or null until all three are read. */
export function v3MarketState(raw: readonly unknown[] | undefined): { settled: boolean; closed: boolean; trading: boolean; outcome: 0 | 1 | 2 } | null {
  const [state, result, trading] = raw ?? [];
  if (typeof state !== 'number' || typeof result !== 'number' || typeof trading !== 'boolean') return null;
  // Market state: 0 open, 1 closed, 2 resolved, 3 cancelled. The page's outcome: 1 YES, 2 NO, 0 cancelled or none.
  return { settled: state >= 2, closed: state === 1, trading, outcome: state === 2 && (result === 1 || result === 2) ? result : 0 };
}
