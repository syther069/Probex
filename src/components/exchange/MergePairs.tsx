'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import type { Hex } from 'viem';
import Button from '@/components/ui/Button';
import type { ExchangeMarket } from '@/lib/exchange/types';
import { amountText } from '@/lib/exchange/words';
import { friendlyError } from '@/lib/v2-trade-ui';

/**
 * One YES and one NO of the same market pay 1 USDC together, whatever the result is. So a wallet that holds both can take that
 * USDC at once, until the result is final. It asks only the wallet and Arc.
 */
export default function MergePairs({ marketId, status, yes, no, unit, question, merge }: {
  marketId: Hex; status: ExchangeMarket['status']; yes: bigint; no: bigint; unit: string; /** Names the market, in a list over several. */ question?: string; merge: (market: Hex, amount: bigint) => Promise<string>;
}) {
  const [busy, setBusy] = useState(false);
  const pairs = yes < no ? yes : no;
  if (pairs === 0n || (status !== 'open' && status !== 'settling')) return null;
  const run = async () => {
    setBusy(true);
    try { toast.success(await merge(marketId, pairs)); } catch (error) { toast.error(friendlyError(error)); } finally { setBusy(false); }
  };
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rule bg-sunken/50 px-4 py-3 text-[13px]">
      <p className="max-w-reading leading-relaxed text-ink-2">
        {question && <span className="block font-medium text-ink">{question}</span>}
        You hold {amountText(pairs, 'pairs')} of YES and NO. A pair pays 1 USDC whatever the result is, so you can have it now. There is no fee of ours, only a small network fee.
      </p>
      <Button size="sm" variant="secondary" loading={busy} disabled={busy} onClick={() => void run()}>Turn them into {amountText(pairs, unit)}</Button>
    </div>
  );
}
