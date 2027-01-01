/** What a mainnet list is narrowed to, read from the address of the page. */
export type Ask = { wallet?: string; market?: string; kind?: string; page?: number; /** The page of one wallet. */ one?: boolean };
type Search = Record<string, string | string[] | undefined>;
const text = (v: string | string[] | undefined) => (typeof v === 'string' ? v.trim().toLowerCase() : '');

export const LOG_KINDS = { orders: 'Orders', trades: 'Matches and payouts', results: 'Results', accounts: 'New accounts', console: 'This console' } as const;
export type LogKind = keyof typeof LOG_KINDS;

/** Anything that is no address, id, kind or page number is left out. */
export function askOf(search: Search): Ask {
  const wallet = text(search.wallet) || text(search.q) || text(search.trader); const market = text(search.market); const kind = text(search.kind); const page = Number(text(search.page));
  return {
    ...(/^0x[0-9a-f]{1,40}$/.test(wallet) ? { wallet } : {}), ...(/^0x[0-9a-f]{64}$/.test(market) ? { market } : {}),
    ...(Object.hasOwn(LOG_KINDS, kind) ? { kind } : {}), ...(Number.isSafeInteger(page) && page > 1 && page <= 100 ? { page } : {}),
  };
}
