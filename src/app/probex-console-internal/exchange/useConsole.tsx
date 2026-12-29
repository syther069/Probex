'use client';

import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Address, Hex } from 'viem';
import { useAccount, usePublicClient, useWalletClient } from 'wagmi';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import { useWallet } from '@/hooks/useWallet';
import { keepWords, keptWords, readArc, rolesOf, stageOf, type ArcMarket, type ArcState, type Role, type Row } from '@/lib/exchange/console';
import type { Clients } from '@/lib/exchange/orders';
import { readMarkets, type ExchangeHealth, type ExchangeMarket } from '@/lib/exchange/types';

type Console = {
  /** Undefined until Arc answered once. */
  arc: ArcState | undefined;
  /** The last reading failed: what is shown may be old, so no state in it hides a button. */
  old: boolean; reading: boolean; /** The state is of exactly the markets on the page, not of a moment before one was added. */ whole: boolean; refresh: () => void;
  account: Address | undefined; roles: Role[] | undefined;
  /** What only reads, and the same with the wallet of the owner. */
  reader: Pick<Clients, 'publicClient' | 'exchange'> | null; clients: Clients | null;
  busy: boolean; setBusy: (busy: boolean) => void;
};
const Context = createContext<Console | null>(null);
export function useConsole(): Console {
  const value = useContext(Context);
  if (!value) throw new Error('outside of the exchange console');
  return value;
}
export const useArcMarket = (id: Hex): ArcMarket | undefined => useConsole().arc?.markets.get(id);

/**
 * The state of the exchange, read by this browser from Arc and again every 15 seconds. It asks neither our server nor the
 * session, so it works while the exchange server is off, and an unattended page still signs out.
 */
export function ConsoleState({ ids, children }: { ids: Hex[]; children: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const { chain, exchange, usdc } = useTradeNetwork();
  const publicClient = usePublicClient({ chainId: chain.id });
  const { address } = useAccount();
  const { data: walletClient } = useWalletClient();
  const queries = useQueryClient();
  const ready = Boolean(publicClient && exchange);
  const state = useQuery({
    queryKey: ['exchange-console', 'arc', exchange, ids], enabled: ready, refetchInterval: 15_000, retry: 1, placeholderData: keepPreviousData,
    queryFn: () => readArc({ publicClient: publicClient!, exchange, usdc }, ids),
  });
  const roles = useQuery({
    queryKey: ['exchange-console', 'roles', exchange, address], enabled: ready && Boolean(address), refetchInterval: 60_000, retry: 1,
    queryFn: () => rolesOf({ publicClient: publicClient!, exchange }, address!),
  });
  // While a failed reading is tried again it counts as pending. It is still not known.
  const old = state.isError || (state.errorUpdateCount > 0 && !state.data);
  const reading = state.isPending && !old;
  const value = useMemo<Console>(() => ({
    arc: state.data, old, reading, whole: Boolean(state.data) && !old && !state.isPlaceholderData, refresh: () => { void queries.invalidateQueries({ queryKey: ['exchange-console'] }); },
    account: address, roles: roles.isError ? undefined : roles.data, reader: publicClient ? { publicClient, exchange } : null,
    clients: publicClient && walletClient && address ? { chain, exchange, usdc, publicClient, walletClient, account: address } : null, busy, setBusy,
  }), [state.data, state.isPlaceholderData, old, reading, queries, address, roles.isError, roles.data, publicClient, walletClient, chain, exchange, usdc, busy]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** Whether the wallet of the owner is on another network than this console. */
export const useWrongNetwork = () => { const { isWrongNetwork, switchChain } = useWallet(); const { chain } = useTradeNetwork(); return { wrong: isWrongNetwork, name: chain.name, change: () => switchChain({ chainId: chain.id }) }; };

/** What the exchange server said. Undefined until it answered, null when it does not. */
export type Answer = { sent?: unknown; health?: ExchangeHealth | null; advice?: Record<string, ReactNode> };
const Arrival = createContext<(answer: Answer) => void>(() => {});
/**
 * The page shows Arc and its buttons at once, and this brings the server's part whenever it comes. So a server that hangs never
 * holds back the pause, and what the owner already opened stays open.
 */
export function Arrived({ sent, health, advice }: Answer) {
  const give = useContext(Arrival);
  useEffect(() => { give({ sent, health, advice }); }, [give, sent, health, advice]);
  return null;
}
export function useAnswer(first: Answer): Answer & { later: (children: ReactNode) => ReactNode } {
  const [answer, setAnswer] = useState(first);
  return { ...answer, later: (children) => <Arrival.Provider value={setAnswer}>{children}</Arrival.Provider> };
}

const PLACE = 'probex-console-markets';
const never = () => () => {};
type Known = { markets: ExchangeMarket[]; words: Map<Hex, ExchangeMarket>; /** When the server last sent them; null: it did just now; '': never. */ since: string | null };

/**
 * The words of the markets. Arc keeps only their hash, so they come from the exchange server, or from what this browser kept
 * (keepWords in lib/exchange/console.ts).
 */
export function useWords(sent: unknown): Known {
  const { exchange } = useTradeNetwork();
  const place = `${PLACE}:${exchange}`;
  const kept = useSyncExternalStore(never, () => { try { return localStorage.getItem(place); } catch { return null; } }, () => null);
  useEffect(() => {
    if (!sent) return;
    try { localStorage.setItem(place, keepWords(localStorage.getItem(place), sent, new Date().toISOString())); } catch { /* a full or blocked store changes nothing today */ }
  }, [sent, place]);
  return useMemo(() => {
    const old = keptWords(kept);
    const markets = sent ? readMarkets(sent) : old.markets;
    return { markets, words: new Map([...old.markets, ...markets].map((m) => [m.id, m])), since: sent ? null : old.at };
  }, [sent, kept]);
}

/** The markets of a page: the ones the server gave, and the ones the owner added by id or found on Arc. */
export function useMarketList(sent: unknown) {
  const [added, setAdded] = useState<Hex[]>([]);
  const { markets, words, since } = useWords(sent);
  const ids = useMemo(() => [...new Set([...markets.map((m) => m.id), ...added])], [markets, added]);
  const add = useCallback((more: Hex[]) => setAdded((all) => [...new Set([...all, ...more])]), []);
  return { words, since, ids, add };
}

/** Every market with its state on Arc and its next step. Without a state it is left out: the page says that Arc was not read. */
export const rowsOf = (arc: ArcState, ids: Hex[], words: Map<Hex, ExchangeMarket>): Row[] => ids.flatMap((id) => {
  const market = arc.markets.get(id);
  const known = words.get(id) ?? null;
  return market ? [{ id, words: known, market, stage: stageOf(known, market, arc.now) }] : [];
});
