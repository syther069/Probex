/**
 * Pure classification used by scripts/backfill-market-chains.mts to tag each markets_index row with the chain it
 * belongs to. It never guesses: a row is assigned only when exactly one chain's contract has the market (and, for
 * V1, the question matches). Rebuild plan Phase 1 task 3.
 */

export type ChainPresence = {
  chainId: number;
  /** The contract the market lives in on that chain (V1 singleton or the V2 market address). */
  contract: string;
  /** Whether the market exists there (V1: getMarket returned a non-empty id; V2: the address has code). */
  found: boolean;
  /** V1 only: the question stored on chain. V2 rows have none to compare. */
  question?: string;
};

export type Classification =
  | { kind: 'assigned'; chainId: number; contract: string }
  | { kind: 'ambiguous'; chainIds: number[] }
  | { kind: 'unmatched' };

export function normalizeQuestion(question: string): string {
  return question.toLowerCase().replace(/\s+/g, ' ').trim().replace(/[?.!\s]+$/, '');
}

export function classifyMarketRow(row: { question: string }, presence: ChainPresence[]): Classification {
  const matches = presence.filter((p) =>
    p.found && (p.question === undefined || normalizeQuestion(p.question) === normalizeQuestion(row.question)));
  if (matches.length === 1) return { kind: 'assigned', chainId: matches[0].chainId, contract: matches[0].contract };
  if (matches.length > 1) return { kind: 'ambiguous', chainIds: matches.map((m) => m.chainId) };
  return { kind: 'unmatched' };
}
