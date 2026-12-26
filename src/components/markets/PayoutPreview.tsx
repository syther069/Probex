'use client';

import { useCallback, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Address } from 'viem';
import { usePublicClient } from 'wagmi';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import Segmented from '@/components/ui/Segmented';
import { formatNumber } from '@/lib/format-time';
import type { Token } from '@/lib/market-display';
import { DEFAULT_QUICK_BET, normalizeQuickBet, QUICK_BET_OPTIONS } from '@/lib/market-insight';

const STORAGE_KEY = 'arcsignal.quickBetLimitUsdc';
const TWO = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
/** Above this share of the price, a trade is large for its market and the preview says so. */
const LARGE_IMPACT = 1.1;

/** What `tokens` (raw, 6 decimals) pay when their side wins, and how many times the `amount` in USDC that is. */
export function payoutFor(tokens: bigint, amount: number): { usdc: string; multiple: string } {
  const usdc = Number(tokens) / 1e6;
  return { usdc: formatNumber(usdc, TWO), multiple: `${(usdc / amount).toFixed(2)}x` };
}

const cents = (price: number) => `${Math.round(price * 100)}¢`;

/** The amount the visitor has in mind, kept on this device. The trade box opens with it. */
export function useTradeAmount(): [number, (amount: number) => void] {
  const [amount, setAmount] = useState<number>(DEFAULT_QUICK_BET);
  useEffect(() => {
    try { setAmount(normalizeQuickBet(window.localStorage.getItem(STORAGE_KEY))); } catch { /* storage unavailable */ }
  }, []);
  const choose = useCallback((next: number) => {
    setAmount(next);
    try { window.localStorage.setItem(STORAGE_KEY, String(next)); } catch { /* the choice just does not persist */ }
  }, []);
  return [amount, choose];
}

/** What `amount` USDC buys on each side right now, from the router: the same quote the trade box shows. */
export function useBuyQuotes(market: Address | undefined, amount: number, enabled: boolean) {
  const trade = useTradeNetwork();
  const publicClient = usePublicClient({ chainId: trade.chain.id });
  return useQuery({
    queryKey: ['buy-quote', trade.id, market, amount],
    queryFn: async (): Promise<Record<Token, bigint>> => {
      const { quoteBuy } = await import('@/lib/market-trade');
      const [YES, NO] = await Promise.all([true, false].map((yes) => quoteBuy({ trade, market: market!, publicClient: publicClient! }, yes, BigInt(amount) * 1_000_000n)));
      return { YES, NO };
    },
    enabled: enabled && !!market && !!publicClient && trade.router !== null,
    staleTime: 10_000, refetchInterval: 15_000, retry: 1,
  });
}

/**
 * What a trade of a chosen size really pays, before the trade box opens. One divided by the price would be right only for a
 * tiny trade: every trade moves the price, and a small market moves a lot.
 */
export function PayoutPreview({ amount, onAmount, tokens, yesPrice, fees, failed }: {
  amount: number; onAmount: (amount: number) => void;
  /** Raw shares per side for `amount`, or null while Arc has not answered. */
  tokens: Record<Token, bigint> | null;
  yesPrice: number | null;
  fees: { protocolBps: number; poolBps: number } | null;
  failed: boolean;
}) {
  const card = (token: Token, color: string, dot: string) => {
    const pays = tokens && tokens[token] > 0n ? payoutFor(tokens[token], amount) : null;
    return (
      <div className="rounded-2xl border border-rule bg-sunken/50 px-4 py-3">
        <span className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink-3"><span aria-hidden className={`h-1.5 w-1.5 rounded-full ${dot}`} />If {token} wins</span>
        {pays ? (
          <>
            <span className={`mt-1 block whitespace-nowrap text-[18px] font-semibold leading-tight tracking-[-0.02em] tabular-nums ${color}`}>{pays.usdc} USDC</span>
            <span className="block text-[12.5px] tabular-nums text-ink-2">{pays.multiple}</span>
          </>
        ) : <span className="mt-1.5 block text-[13px] text-ink-3">{failed ? '—' : 'Loading…'}</span>}
      </div>
    );
  };

  const large = tokens && yesPrice !== null ? (['YES', 'NO'] as const).map((token) => {
    const price = token === 'YES' ? yesPrice : 1 - yesPrice;
    const average = tokens[token] > 0n ? amount / (Number(tokens[token]) / 1e6) : 0;
    return { token, price, average, ratio: average / price };
  }).reduce((a, b) => (b.ratio > a.ratio ? b : a)) : null;

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[13px] font-medium text-ink-2">For <span className="tabular-nums text-ink">{amount} USDC</span> you get</span>
        <Segmented
          size="sm" label="Amount in USDC" value={String(amount)} onChange={(id) => onAmount(Number(id))}
          items={QUICK_BET_OPTIONS.map((n) => ({ id: String(n), label: String(n) }))}
        />
      </div>
      <div className="grid grid-cols-2 gap-2.5" aria-live="polite">
        {card('YES', 'text-yes', 'bg-yes')}
        {card('NO', 'text-no', 'bg-no')}
      </div>
      {failed && !tokens && <p className="text-[12px] text-ink-3">The payout could not be read from Arc. It is tried again in a moment, and the trade box shows it too.</p>}
      {large && large.ratio > LARGE_IMPACT && (
        <p className="rounded-xl bg-warning/10 px-3 py-2 text-[12px] leading-relaxed text-warning">
          {`${amount} USDC is a lot for this small market, so you pay about ${cents(large.average)} a share instead of ${cents(large.price)}. A smaller amount gets a better price.`}
        </p>
      )}
      {fees && <p className="text-[12px] leading-relaxed text-ink-3">{`If you are wrong, you lose the ${amount} USDC. Fees are included: ${fees.protocolBps / 100}% for Probex and ${fees.poolBps / 100}% for the pool.`}</p>}
    </div>
  );
}
