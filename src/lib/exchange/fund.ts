/**
 * Giving a market something to trade against. The exchange has no pool: people trade with each other. So the PROPOSER wallet places
 * buys of YES and of NO that wait. Its USDC stays in the wallet until somebody takes the other side.
 */
import type { Hex } from 'viem';
import { PlainError } from '@/lib/v2-trade-ui';
import { checkSigner } from './console';
import type { FundPlan } from './desk';
import { placeOrder, type Clients, type PlaceStep } from './orders';
import type { ExchangeMarket, ExchangeRules } from './types';

export type Funded = { placed: Hex[]; of: number; /** Why it stopped before the end. */ problem: unknown };

/** One USDC permission for all orders, then one free signature for each. What was placed stays when a later one fails. */
export async function fundMarket(clients: Clients, { market, rules, plan, onStep }: {
  market: Pick<ExchangeMarket, 'id' | 'feeBps' | 'tradingEnds'>; rules: ExchangeRules; plan: FundPlan; onStep: (step: PlaceStep, number: number) => void;
}): Promise<Funded> {
  // Two prices that meet would make the wallet trade with itself.
  if (plan.yesCents + plan.noCents >= 100 || plan.orders.some((o) => o.priceCents !== (o.yes ? plan.yesCents : plan.noCents))) throw new PlainError('These prices do not fit together. Nothing was signed.');
  await checkSigner(clients, 'PROPOSER');
  const placed: Hex[] = [];
  for (const [i, { yes, priceCents, amount }] of plan.orders.entries()) {
    try {
      const { hash } = await placeOrder(clients, { market, rules, side: { buy: true, yes }, tokens: amount, cents: priceCents, allowFor: i === 0 ? plan.need : undefined, onStep: (step) => onStep(step, i + 1) });
      placed.push(hash);
    } catch (problem) {
      if (placed.length === 0) throw problem;
      return { placed, of: plan.orders.length, problem };
    }
  }
  return { placed, of: plan.orders.length, problem: null };
}
