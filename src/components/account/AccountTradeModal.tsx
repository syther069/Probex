'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { usePublicClient } from 'wagmi';
import { formatUnits, type Address, type Hex } from 'viem';
import { AlertCircle, Loader2, X } from 'lucide-react';
import { arcChain } from '@/lib/contracts';
import { ARCSIGNAL_MARKET_V2_1_ABI, ARCSIGNAL_ROUTER_V2_1_ABI, ARCSIGNAL_V2_1_ROUTER_ADDRESS } from '@/lib/contracts-v2_1';
import { nowSeconds } from '@/lib/v2_1-trade';
import { formatUsdc, friendlyError, parseUsdc } from '@/lib/v2-trade-ui';
import { useTradingDialog } from '@/components/layout/TradingDesign';
import { useProbexAccount } from '@/lib/account/useProbexAccount';
import { buyCalls } from '@/lib/account/calls';
import { checkUserOp, type CallResult } from '@/lib/account/circle';
import { spendable } from '@/lib/account/reserve';
import { describeSendResult, requestSignIn, tradeButtonState, type SendMessage } from '@/lib/account/quote';

/** Result line for a user operation; while `pending` it re-checks the bundler every 10 s. */
export function SendOutcome({ result, onSettled }: { result: CallResult | 'cancelled'; onSettled?: () => void }) {
  const [current, setCurrent] = useState<CallResult | 'cancelled'>(result);
  useEffect(() => { setCurrent(result); }, [result]);
  const hash = current !== 'cancelled' && current.status === 'pending' ? current.userOpHash : null;
  useEffect(() => {
    if (!hash) return;
    const id = setInterval(() => {
      checkUserOp(hash as Hex).then((r) => { if (r.status !== 'pending') { setCurrent(r); onSettled?.(); } }, () => {});
    }, 10_000);
    return () => clearInterval(id);
  }, [hash, onSettled]);
  const msg: SendMessage = describeSendResult(current);
  const txHash = current !== 'cancelled' ? current.txHash : null;
  const tone = msg.kind === 'success' ? 'border-[#4FDBC8]/30 bg-[#4FDBC8]/10 text-[#4FDBC8]'
    : msg.kind === 'reverted' ? 'border-[#FFB4AB]/30 bg-[#FFB4AB]/10 text-[#FFB4AB]'
      : 'border-[#403947] bg-[#252229] text-[#B0ABB5]';
  return (
    <div role="status" className={`rounded-xl border p-3 text-sm ${tone}`}>
      {msg.text}
      {txHash ? <> <a href={`${arcChain.blockExplorers.default.url}/tx/${txHash}`} target="_blank" rel="noreferrer" className="underline">View on explorer</a></> : null}
    </div>
  );
}

/** Buy YES or NO on a V2.1 market from the Probex account: approve + buy in one user operation. */
export function AccountTradeModal({ marketAddress, question, initialBuyYes, onClose }: {
  marketAddress: Address;
  question: string;
  initialBuyYes: boolean;
  onClose: () => void;
}) {
  const dialogRef = useTradingDialog(true);
  const publicClient = usePublicClient({ chainId: arcChain.id });
  const { status, address, balance, send, refreshBalance } = useProbexAccount();
  const [buyYes, setBuyYes] = useState(initialBuyYes);
  const [amount, setAmount] = useState('');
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
      if (out <= 0n) throw new Error('AMM liquidity is too thin for this position.');
      const r = await send(buyCalls({ router, market: marketAddress, buyYes, usdcIn: amountRaw, quotedOut: out, account: address, nowSec: nowSeconds() }), 'buy');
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="account-trade-title" className="max-h-[calc(100dvh-24px)] w-full max-w-lg overflow-y-auto rounded-2xl border border-[#403947] bg-[#1C1B1B] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#403947]/70 p-5">
          <div>
            <div className="font-mono text-[11px] font-bold uppercase tracking-[0.08em] text-[#DDB7FF]">Probex account</div>
            <h2 id="account-trade-title" className="mt-1 font-display text-xl font-bold text-[#F1EEF4]">Place a position</h2>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-2 text-[#B0ABB5] hover:bg-white/5 hover:text-white" aria-label="Close position dialog"><X size={20} /></button>
        </div>
        <div className="space-y-4 p-5">
          <p className="text-sm text-[#F1EEF4]">{question}</p>
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Side">
            {([true, false] as const).map((yes) => (
              <button key={String(yes)} type="button" role="radio" aria-checked={buyYes === yes} disabled={busy} onClick={() => setBuyYes(yes)}
                className={`min-h-[44px] rounded-xl border text-sm font-bold ${buyYes === yes ? 'border-[#DDB7FF] bg-[#DDB7FF]/15 text-[#F1EEF4]' : 'border-[#403947] text-[#B0ABB5]'}`}>{yes ? 'YES' : 'NO'}</button>
            ))}
          </div>
          <label htmlFor="account-trade-amount" className="block font-mono text-xs font-bold uppercase tracking-wider text-[#B0ABB5]">Amount in USDC</label>
          <div className="flex items-center rounded-xl border border-[#403947] bg-[#252229] p-3 focus-within:border-[#DDB7FF]">
            <input id="account-trade-amount" value={amount} onChange={(e) => { setAmount(e.target.value); setError(null); setResult(null); }} inputMode="decimal" placeholder="0.00"
              className="min-w-0 flex-1 bg-transparent font-mono text-2xl font-bold text-[#F1EEF4] outline-none placeholder:text-[#B0ABB5]/30" />
            <button type="button" disabled={maxRaw <= 0n} onClick={() => setAmount(formatUnits(maxRaw, 6))} className="rounded-lg border border-[#DDB7FF]/30 bg-[#DDB7FF]/10 px-3 py-2 font-mono text-xs font-bold text-[#DDB7FF] disabled:opacity-40">MAX</button>
          </div>
          <p className="text-xs text-[#B0ABB5]">
            Account balance {balance !== null ? formatUsdc(balance) : 'not loaded'}. 0.05 USDC always stays in the account to pay network fees.
          </p>
          {quotedOut !== null && amountRaw > 0n ? (
            <div className="rounded-xl border border-[#4FDBC8]/30 bg-[#4FDBC8]/10 p-3 text-sm" aria-live="polite">
              <strong className="text-[#4FDBC8]">You get at least ≈ {formatUsdc(quotedOut * 9_750n / 10_000n, buyYes ? 'YES' : 'NO')}</strong>
              <span className="block text-xs text-[#B0ABB5]">After a 2.5% price-move cushion. One confirmation covers the approval and the buy. The network fee is paid in USDC from this account.</span>
            </div>
          ) : null}
          <button type="button" onClick={() => void place()} disabled={!state.enabled || busy || invalid}
            className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#DDB7FF] px-4 font-mono text-xs font-bold uppercase tracking-wider text-[#131313] disabled:cursor-not-allowed disabled:opacity-45">
            {busy ? <Loader2 size={16} className="animate-spin" /> : null}{busy ? 'Confirm in your account…' : state.label}
          </button>
          {invalid ? <p role="alert" className="text-sm text-[#FFB4AB]">Enter a valid amount with up to 6 decimals.</p> : null}
          {error ? <div role="alert" className="flex gap-2 rounded-xl border border-[#FFB4AB]/30 bg-[#FFB4AB]/10 p-3 text-sm text-[#FFB4AB]"><AlertCircle size={16} className="mt-0.5 shrink-0" /><span>{error}</span></div> : null}
          {result ? <SendOutcome result={result} onSettled={() => void refreshBalance()} /> : null}
        </div>
      </div>
    </div>
  );
}
