'use client';

import { useCallback, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Hash } from 'viem';
import { useAccount } from 'wagmi';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import { useProbexAccount } from '@/lib/account/useProbexAccount';
import { networkPath } from '@/lib/network-selection';
import type { NetworkId } from '@/lib/networks';
import { pendingTrades, rememberTrade, saveTradeNow } from '@/lib/pending-trades';
import type { PortfolioPosition } from '@/lib/v2_1-portfolio';
import type { WalletHistoryEntry } from '@/lib/wallet-portfolio';

export type Portfolio = {
  enabled: boolean;
  source: string;
  complete: boolean;
  positions: PortfolioPosition[];
  /** Null on a V3 network, which has no history yet. */
  history: WalletHistoryEntry[] | null;
  unsaved: Hash[];
};

async function fetchPortfolio(network: NetworkId, address: string): Promise<Portfolio> {
  const query = new URLSearchParams({ address });
  // Trades nobody has saved yet: the server reads them from Arc, so they show at once.
  const unsaved = pendingTrades(network).slice(-5);
  if (unsaved.length) query.set('tx', unsaved.join(','));
  const response = await fetch(networkPath(`/api/portfolio/v2_1?${query}`, network), { cache: 'no-store' });
  const body = await response.json().catch(() => null) as (Partial<Portfolio> & { error?: string }) | null;
  if (!response.ok || !body) throw new Error(body?.error ?? 'Your positions are unavailable right now.');
  return {
    enabled: body.enabled !== false, source: body.source ?? 'none', complete: body.complete !== false,
    positions: body.positions ?? [], history: body.history ?? null, unsaved: body.unsaved ?? [],
  };
}

/** Whose positions the site shows: the signed-in Probex account's when accounts are on, else the connected wallet's. */
export function useTradingAddress(): { address: string | undefined; usingAccount: boolean } {
  const { accounts } = useTradeNetwork();
  const { address: wallet } = useAccount();
  const { address: account } = useProbexAccount();
  return accounts && account !== null ? { address: account, usingAccount: true } : { address: wallet, usingAccount: false };
}

/**
 * The visitor's own wallet, when it is not the address they trade from. A wallet that signs in gets a Probex account with an
 * address of its own; what the wallet bought by itself before that stays with the wallet, and only the wallet can sell or
 * claim it. The address is known while the wallet is disconnected too.
 */
export function useOwnWallet(): string | undefined {
  const { address: wallet } = useAccount();
  const { account } = useProbexAccount();
  const { address: trading, usingAccount } = useTradingAddress();
  const own = wallet ?? account?.ownerAddress ?? undefined;
  return usingAccount && own?.toLowerCase() !== trading?.toLowerCase() ? own : undefined;
}

/**
 * What a wallet holds and what it did, shared by the Portfolio, the market page and the menu, so they always show the same.
 * `refreshMs` reads it again that often while the page is visible, for a result that is recorded in the meantime.
 */
export function usePortfolio(address: string | undefined, { enabled = true, refreshMs }: { enabled?: boolean; refreshMs?: number } = {}) {
  const { id } = useTradeNetwork();
  const query = useQuery({
    queryKey: ['portfolio', id, address?.toLowerCase()],
    queryFn: () => fetchPortfolio(id, address!),
    enabled: !!address && enabled,
    staleTime: 5_000,
    refetchInterval: refreshMs ?? false,
    refetchOnWindowFocus: 'always',
    retry: 1,
  });

  // Trades that are only on chain so far: ask for them to be saved, also when they were made on another device.
  const unsaved = query.data?.unsaved;
  useEffect(() => {
    if (!unsaved) return;
    for (const hash of new Set([...unsaved, ...pendingTrades(id)])) void saveTradeNow(id, hash);
  }, [unsaved, id]);

  return query;
}

/** What a trade changes: the USDC balance, the portfolio, and the prices and tokens the page reads from Arc. */
const CHANGED = new Set(['arc-usdc-balance', 'portfolio', 'buy-quote', 'readContract', 'readContracts']);

/**
 * Call after every confirmed buy, sale, merge or claim. Shows it everywhere without a reload, and has it saved on the
 * server right away. `sent` is for the moment the wallet returns the hash: from then on the trade cannot get lost.
 */
export function useAfterTrade() {
  const client = useQueryClient();
  const { id } = useTradeNetwork();
  const refresh = useCallback(() => client.invalidateQueries({ predicate: (query) => CHANGED.has(String(query.queryKey[0])) }), [client]);
  const sent = useCallback((hash: Hash) => rememberTrade(id, hash), [id]);
  const confirmed = useCallback(async (hash: Hash | null) => {
    if (hash) rememberTrade(id, hash);
    void refresh();
    if (hash) await saveTradeNow(id, hash);
    // Arc's nodes are not all equally fast. By now the server has seen the receipt, so this read has the new balances.
    await refresh();
  }, [id, refresh]);
  return { sent, confirmed };
}
