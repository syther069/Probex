/** Live fees on Arc Testnet: 0.5% when USDC enters a market, 1% on the swap in the pool (docs-site.test.tsx checks both). */
const PROTOCOL_FEE = 0.005;
const POOL_FEE = 0.01;

/**
 * Shares a buy gives in a pool so deep that the trade does not move the price. It follows the router: the fee comes out of
 * the amount, the rest becomes YES and NO pairs, and the unwanted side is swapped in the pool. A real pool gives fewer.
 */
export function estimateShares(usdc: number, price: number): number {
  if (!(usdc > 0) || !(price > 0 && price < 1)) return 0;
  const pairs = usdc / (1 + PROTOCOL_FEE);
  return pairs + pairs * (1 - POOL_FEE) * ((1 - price) / price);
}
