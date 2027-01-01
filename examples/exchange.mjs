/**
 * The state of the Probex exchange, straight from Arc mainnet: limits, and what it holds.
 *
 *   npm run example:exchange
 */
import { read, record, usdc } from './arc.mjs';

const [paused, [order, market, total], mostOrder, mostMarket, mostTotal, locked, owed] = await Promise.all(
  ['paused', 'limits', 'hardOrderLimit', 'hardMarketLimit', 'hardTotalLimit', 'totalLocked', 'owed'].map((name) => read(name)),
);
console.log(`Probex exchange ${record.exchange}
  Matching           ${paused ? 'paused' : 'open'}
  One order          ${usdc(order)}, never more than ${usdc(mostOrder)}
  One market         ${usdc(market)}, never more than ${usdc(mostMarket)}
  All markets        ${usdc(total)}, never more than ${usdc(mostTotal)}
  Locked in markets  ${usdc(locked)}
  Owed in all        ${usdc(owed)}, with bonds and fees`);
