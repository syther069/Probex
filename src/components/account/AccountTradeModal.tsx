'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { usePublicClient } from 'wagmi';
import { formatUnits, type Address, type Hex } from 'viem';
import { AlertCircle, Loader2 } from 'lucide-react';
import { arcChain } from '@/lib/contracts';
import { ARCSIGNAL_MARKET_V2_1_ABI, ARCSIGNAL_ROUTER_V2_1_ABI, ARCSIGNAL_V2_1_ROUTER_ADDRESS } from '@/lib/contracts-v2_1';
import { nowSeconds } from '@/lib/v2_1-trade';
import { SLIPPAGE_LABEL, formatUsdc, friendlyError, minAfterSlippage, parseUsdc } from '@/lib/v2-trade-ui';
import { payoutFor } from '@/components/markets/PayoutPreview';
import Sheet from '@/components/ui/Sheet';
import { buttonClasses } from '@/components/ui/Button';
import { useProbexAccount } from '@/lib/account/useProbexAccount';
import { buyCalls } from '@/lib/account/calls';
import { checkUserOp, type CallResult } from '@/lib/account/circle';
import { spendable } from '@/lib/account/reserve';
import { describeSendResult, requestSignIn, tradeButtonState, tradeLocked, type SendMessage } from '@/lib/account/quote';
import { activeArcNetworkId } from '@/lib/arc-network';
import { usdcUnit } from '@/components/ui/format';
import { showTxToast } from '@/components/ui/TxToast';

/**
 * Result line for a user operation; while `pending` it re-checks the bundler every 10 s.
 * With `toastTitle`, a confirmed transaction also raises a toast linking its hash on the Arc explorer (once per hash).
 */
export function SendOutcome({ result, onSettled, toastTitle }: { result: CallResult | 'cancelled'; onSettled?: (settled: CallResult) => void; toastTitle?: string }) {
  const [current, setCurrent] = useState<CallResult | 'cancelled'>(result);
  useEffect(() => { setCurrent(result); }, [result]);
  const toasted = useRef<string | null>(null);
  useEffect(() => {
    if (!toastTitle || current === 'cancelled' || current.status !== 'success' || !current.txHash) return;
    if (toasted.current === current.txHash) return;
    toasted.current = current.txHash;
    showTxToast({ title: toastTitle, hash: current.txHash });
  }, [current, toastTitle]);
  const hash = current !== 'cancelled' && current.status === 'pending' ? current.userOpHash : null;
  useEffect(() => {
    if (!hash) return;
    const id = setInterval(() => {
      checkUserOp(hash as Hex).then((r) => { if (r.status !== 'pending') { setCurrent(r); onSettled?.(r); } }, () => {});
    }, 10_000);
    return () => clearInterval(id);
  }, [hash, onSettled]);
  const msg: SendMessage = describeSendResult(current);
  const txHash = current !== 'cancelled' ? current.txHash : null;
  const tone = msg.kind === 'success' ? 'border-success/40 bg-success/10 text-success'
    : msg.kind === 'reverted' ? 'border-danger/40 bg-danger/10 text-danger'
      : 'border-rule bg-sunken text-ink-2';
  return (
    <div role="status" className={`rounded-lg border p-3 text-sm ${tone}`}>
      {msg.text}
      {txHash ? <> <a href={`${arcChain.blockExplorers.default.url}/tx/${txHash}`} target="_blank" rel="noreferrer" className="underline">View on explorer</a></> : null}
    </div>
  );
}

/** Buy YES or NO on a V2.1 market from the Probex account: approve + buy in one user operation. */
export function AccountTradeModal({ marketAddress, question, initialBuyYes, initialAmount, onClose }: {
  marketAddress: Address;
  question: string;
  initialBuyYes: boolean;
  /** Pre-filled amount in USDC, from the Follow the AI quick bet. */
  initialAmount?: number;
  onClose: () => void;
}) {
  const publicClient = usePublicClient({ chainId: arcChain.id });
  const { status, address, balance, send, refreshBalance } = useProbexAccount();
  const [buyYes, setBuyYes] = useState(initialBuyYes);
  const [amount, setAmount] = useState(initialAmount ? String(initialAmount) : '');
  const [tradingOpen, setTradingOpen] = useState<boolean | null>(null);
  const [quotedOut, setQuotedOut] = useState<bigint | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CallResult | 'cancelled' | null>(null);

  const router = ARCSIGNAL_V2_1_ROUTER_ADDRESS;
  const amountRaw = parseUsdc(amount) ?? 0n;
  const invalid = amount.length > 0 && parseUsdc(amount) === null;

  useEffect(() => {
    if (!publicClient) return;
    let live = true;
    publicClient.readContract({ address: marketAddress, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'tradingOpen' })
      .then((open) => { if (live) setTradingOpen(Boolean(open)); })
      .catch(() => { if (live) { setTradingOpen(false); setError('Probex accounts trade the newer Arc markets only. This market is not one of them.'); } });
    return () => { live = false; };
  }, [publicClient, marketAddress]);

  useEffect(() => {
    if (!publicClient || !router || amountRaw <= 0n) { setQuotedOut(null); return; }
    let live = true;
    publicClient.readContract({ address: router, abi: ARCSIGNAL_ROUTER_V2_1_ABI, functionName: 'quoteBuy', args: [marketAddress, buyYes, amountRaw] })
      .then(([, out]) => { if (live) setQuotedOut(out); })
      .catch(() => { if (live) setQuotedOut(null); });
    return () => { live = false; };
  }, [publicClient, router, marketAddress, buyYes, amountRaw]);

  const state = tradeButtonState({
    status, balance, amount: amountRaw, tradingOpen: tradingOpen === true && router !== null, side: buyYes ? 'YES' : 'NO',
  });
  const needsAccount = status === 'signed-out' || status === 'read-only';

  const place = useCallback(async () => {
    if (needsAccount) { requestSignIn(); return; }
    if (!publicClient || !router || !address) return;
    setBusy(true); setError(null); setResult(null);
    try {
      // Fresh quote right before sending so the minimum output tracks the live price.
      const [, out] = await publicClient.readContract({ address: router, abi: ARCSIGNAL_ROUTER_V2_1_ABI, functionName: 'quoteBuy', args: [marketAddress, buyYes, amountRaw] });
      if (out <= 0n) throw new Error('This market is too small for this trade. Try a smaller amount.');
      const r = await send(buyCalls({ router, market: marketAddress, buyYes, usdcIn: amountRaw, quotedOut: out, account: address, nowSec: nowSeconds() }));
      setResult(r);
      if (r !== 'cancelled' && r.status === 'success') setAmount('');
      void refreshBalance();
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }, [needsAccount, publicClient, router, address, marketAddress, buyYes, amountRaw, send, refreshBalance]);

  const maxRaw = balance !== null ? spendable(balance) : 0n;

  return (
    <Sheet open onClose={onClose} title="Place a position" description="From your Probex account">
        <div className="space-y-4">
          <p className="text-sm text-ink">{question}</p>
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Side">
            {([true, false] as const).map((yes) => (
              <button key={String(yes)} type="button" role="radio" aria-checked={buyYes === yes} disabled={busy} onClick={() => setBuyYes(yes)}
                className={`min-h-[44px] rounded-lg border text-sm font-semibold transition-colors duration-150 ${buyYes === yes ? (yes ? 'border-yes bg-yes-subtle text-yes' : 'border-no bg-no-subtle text-no') : 'border-rule text-ink-2 hover:bg-sunken'}`}>{yes ? 'YES' : 'NO'}</button>
            ))}
          </div>
          <label htmlFor="account-trade-amount" className="block text-[13px] font-medium text-ink-2">Amount in {usdcUnit(activeArcNetworkId === 'testnet')}</label>
          <div className="flex items-center gap-2 rounded-lg border border-rule-strong bg-sunken px-3 py-2 focus-within:border-ink-2 focus-within:ring-2 focus-within:ring-cta/40">
            <input id="account-trade-amount" value={amount} onChange={(e) => { setAmount(e.target.value); setError(null); setResult(null); }} inputMode="decimal" placeholder="0.00"
              className="min-w-0 flex-1 bg-transparent font-mono text-2xl font-semibold text-ink outline-none placeholder:text-ink-3 num" />
            <button type="button" disabled={maxRaw <= 0n} onClick={() => setAmount(formatUnits(maxRaw, 6))} className="h-9 rounded-md border border-rule-strong px-3 text-sm font-medium text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-40">Max</button>
          </div>
          <p className="text-xs text-ink-2">
            Account balance {balance !== null ? formatUsdc(balance) : 'not loaded'}. 0.05 USDC always stays in the account to pay network fees.
          </p>
          {quotedOut !== null && amountRaw > 0n ? (
            <div className="rounded-lg border border-rule bg-sunken p-3 text-sm" aria-live="polite">
              <strong className="font-mono font-semibold text-ink num">You get about {formatUsdc(quotedOut, buyYes ? 'YES' : 'NO')}</strong>
              <span className="block text-ink">If {buyYes ? 'YES' : 'NO'} wins, that pays {formatUsdc(quotedOut)} ({payoutFor(quotedOut, Number(amount)).multiple}).</span>
              <span className="block text-xs text-ink-2">At least {formatUsdc(minAfterSlippage(quotedOut), buyYes ? 'YES' : 'NO')} at this price. The price is checked again when you confirm, and the trade stops if it would pay more than {SLIPPAGE_LABEL} less. One confirmation covers the approval and the buy. The network fee is paid in USDC from this account.</span>
            </div>
          ) : null}
          <button type="button" onClick={() => void place()} disabled={!state.enabled || busy || invalid || tradeLocked(result)}
            className={`${buttonClasses('primary', 'lg')} w-full gap-2`}>
            {busy ? <Loader2 size={16} className="animate-spin" /> : null}{busy ? 'Confirm in your account…' : state.label}
          </button>
          {invalid ? <p role="alert" className="text-sm text-danger">Enter a valid amount with up to 6 decimals.</p> : null}
          {error ? <div role="alert" className="flex gap-2 rounded-lg border border-danger/40 bg-danger/10 p-3 text-sm text-danger"><AlertCircle size={16} className="mt-0.5 shrink-0" /><span>{error}</span></div> : null}
          {result ? <SendOutcome result={result} onSettled={(r) => { setResult(r); void refreshBalance(); }} toastTitle={`Bought ${buyYes ? 'YES' : 'NO'}`} /> : null}
        </div>
    </Sheet>
  );
}
