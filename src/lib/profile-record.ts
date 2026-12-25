/** What a wallet's positions and history add up to, for a profile. Pure; the Portfolio reads the data (wallet-portfolio.ts). */
import type { PortfolioPosition } from './v2_1-portfolio';
import type { WalletHistoryEntry } from './wallet-portfolio';

/** Lost shares stay in the wallet for ever and pay nothing. The history says so; they are not an open position. */
export const heldPositions = (positions: PortfolioPosition[]): PortfolioPosition[] =>
  positions.filter((p) => !(p.stage === 'resolved' && p.claim === null));

const WON = new Set(['won', 'claimed']);
/** The sum in USDC of the known amounts, or null when none is known. */
function total(amounts: (string | null)[]): number | null {
  const known = amounts.filter((raw) => raw !== null);
  return known.length ? Number(known.reduce((sum, raw) => sum + BigInt(raw), 0n)) / 1e6 : null;
}

export type RecordSummary = {
  /** What the open positions are worth now. Null when they are not given or have no price. */
  value: number | null;
  pnl: number | null;
  /** Markets traded, null when the history is not given. */
  markets: number | null;
  /** Of the markets that ended with a result while shares were held. */
  won: number; decided: number;
  /** Some markets have amounts nobody can know, so they are not in `pnl`. */
  unknown: boolean;
};

export function summarize(positions: PortfolioPosition[] | undefined, history: WalletHistoryEntry[] | undefined): RecordSummary {
  const held = positions && heldPositions(positions);
  const won = history?.filter((h) => WON.has(h.status)).length ?? 0;
  return {
    value: held ? (held.length ? total(held.flatMap((p) => [p.yes, p.no]).filter((side) => side !== null).map((side) => side.valueRaw)) : 0) : null,
    pnl: history ? total(history.map((h) => h.pnlRaw)) : null,
    markets: history?.length ?? null,
    won, decided: won + (history?.filter((h) => h.status === 'lost').length ?? 0),
    unknown: history?.some((h) => h.pnlRaw === null) ?? false,
  };
}
