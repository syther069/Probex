'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { usePublicClient } from 'wagmi';
import { formatUnits, type Address } from 'viem';
import { AlertCircle, Loader2, X } from 'lucide-react';
import { arcChain } from '@/lib/contracts';
import { ARCSIGNAL_MARKET_V2_ABI, OUTCOME_TOKEN_V2_ABI, PREDICTION_MARKET_AMM_V2_ABI } from '@/lib/contracts-v2';
import { ARCSIGNAL_MARKET_V2_1_ABI, ARCSIGNAL_V2_1_ROUTER_ADDRESS } from '@/lib/contracts-v2_1';
import { planSell } from '@/lib/v2-market-math';
import { nowSeconds } from '@/lib/v2_1-trade';
import { SLIPPAGE_BPS, formatUsdc, friendlyError, parseUsdc } from '@/lib/v2-trade-ui';
import { useTradingDialog } from '@/components/layout/TradingDesign';
import { useProbexAccount } from '@/lib/account/useProbexAccount';
import { sellCalls } from '@/lib/account/calls';
import type { CallResult } from '@/lib/account/circle';
import { requestSignIn } from '@/lib/account/quote';
import { SendOutcome } from './AccountTradeModal';

type Chain = {
  open: boolean; yesToken: Address; noToken: Address; reserves: { yes: bigint; no: bigint };
  fees: { protocol: bigint; lp: bigint }; balances: { yes: bigint; no: bigint };
};

/** Sell YES or NO on a V2.1 market from the Probex account: approve + sell in one user operation. */
export function AccountSellModal({ marketAddress, ammAddress, question, onClose }: {
  marketAddress: Address; ammAddress: Address; question: string; onClose: () => void;
}) {
  const dialogRef = useTradingDialog(true);
  const publicClient = usePublicClient({ chainId: arcChain.id });
  const { status, address, balance, send, refreshBalance } = useProbexAccount();
  const [chain, setChain] = useState<Chain | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [token, setToken] = useState<'YES' | 'NO'>('YES');
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CallResult | 'cancelled' | null>(null);
  const router = ARCSIGNAL_V2_1_ROUTER_ADDRESS;
  const signedIn = status === 'signed-in';

  const load = useCallback(async () => {
    if (!publicClient || !address) return null;
    const read = (fn: 'marketStateIsOpen' | 'exposurePaused' | 'yesToken' | 'noToken') =>
      publicClient.readContract({ address: marketAddress, abi: ARCSIGNAL_MARKET_V2_ABI, functionName: fn });
    await publicClient.readContract({ address: marketAddress, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'tradingCutoff' })
      .catch(() => { throw new Error('v2'); });
    const [open, paused, yesToken, noToken, reserves, protocolFee, lpFee] = await Promise.all([
      read('marketStateIsOpen'), read('exposurePaused'), read('yesToken'), read('noToken'),
      publicClient.readContract({ address: ammAddress, abi: PREDICTION_MARKET_AMM_V2_ABI, functionName: 'reserves' }),
      publicClient.readContract({ address: ammAddress, abi: PREDICTION_MARKET_AMM_V2_ABI, functionName: 'protocolFeeBps' }),
      publicClient.readContract({ address: ammAddress, abi: PREDICTION_MARKET_AMM_V2_ABI, functionName: 'lpFeeBps' }),
    ]);
    const bal = (t: Address) => publicClient.readContract({ address: t, abi: OUTCOME_TOKEN_V2_ABI, functionName: 'balanceOf', args: [address] });
    const [yb, nb] = await Promise.all([bal(yesToken as Address), bal(noToken as Address)]);
    const next: Chain = {
      open: Boolean(open) && !paused, yesToken: yesToken as Address, noToken: noToken as Address,
      reserves: { yes: reserves[0], no: reserves[1] }, fees: { protocol: BigInt(protocolFee), lp: BigInt(lpFee) },
      balances: { yes: yb, no: nb },
    };
    setChain(next);
    return next;
  }, [publicClient, address, marketAddress, ammAddress]);

  useEffect(() => {
    if (!address) return;
    load().then((c) => { if (c && c.balances.yes === 0n && c.balances.no > 0n) setToken('NO'); })
      .catch((e: unknown) => setLoadError(e instanceof Error && e.message === 'v2'
        ? 'Probex accounts trade the newer Arc markets only. This market is not one of them.'
        : 'Could not read your position from Arc. Please try again in a moment.'));
  }, [load, address]);

  const held = chain ? (token === 'YES' ? chain.balances.yes : chain.balances.no) : 0n;
  const parsed = parseUsdc(amount);
  const amountRaw = parsed ?? 0n;
  const plan = chain && chain.open && amountRaw > 0n && amountRaw <= held
    ? planSell({
      amount: amountRaw,
      reserveHeld: token === 'YES' ? chain.reserves.yes : chain.reserves.no,
      reserveOther: token === 'YES' ? chain.reserves.no : chain.reserves.yes,
      protocolFeeBps: chain.fees.protocol, lpFeeBps: chain.fees.lp, slippageBps: SLIPPAGE_BPS,
    })
    : null;
  const validation = !chain || !chain.open ? null
    : amount.length > 0 && parsed === null ? 'Enter a valid amount with up to 6 decimals.'
      : amountRaw > held ? `You only hold ${formatUsdc(held, token)}.`
        : amountRaw > 0n && !plan ? 'This amount is too small to sell.' : null;
  // The fee is paid from USDC in the account, so the account must hold some.
  const noFeeFunds = balance !== null && balance < 50_000n;

  const sell = useCallback(async () => {
    if (!signedIn) { requestSignIn(); return; }
    if (!publicClient || !router || !address || !chain) return;
    setBusy(true); setError(null); setResult(null);
    try {
      const live = await load();
      if (!live || !live.open) throw new Error('MarketUnavailable');
      const sellYes = token === 'YES';
      const fresh = planSell({
        amount: amountRaw, reserveHeld: sellYes ? live.reserves.yes : live.reserves.no,
        reserveOther: sellYes ? live.reserves.no : live.reserves.yes,
        protocolFeeBps: live.fees.protocol, lpFeeBps: live.fees.lp, slippageBps: SLIPPAGE_BPS,
      });
      if (!fresh) throw new Error('This amount is too small to sell.');
      const quotedSwapOut = await publicClient.readContract({
        address: ammAddress, abi: PREDICTION_MARKET_AMM_V2_ABI, functionName: 'quoteExactInput', args: [sellYes, fresh.swapIn],
      });
      const r = await send(sellCalls({
        router, market: marketAddress, token: sellYes ? live.yesToken : live.noToken, isYes: sellYes, tokensIn: amountRaw,
        swapIn: fresh.swapIn, quotedSwapOut, account: address, nowSec: nowSeconds(),
      }), 'sell');
      setResult(r);
      if (r !== 'cancelled' && r.status === 'success') setAmount('');
      void refreshBalance();
      await load();
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }, [signedIn, publicClient, router, address, chain, load, token, amountRaw, ammAddress, marketAddress, send, refreshBalance]);

  const label = !signedIn ? (status === 'read-only' ? 'Reconnect wallet' : status === 'restoring' ? 'Loading account' : 'Sign in to trade')
    : noFeeFunds ? 'Add USDC to cover the network fee' : `Sell ${token}`;
  const enabled = !signedIn ? status !== 'restoring' : Boolean(plan) && !validation && !noFeeFunds;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="account-sell-title" className="max-h-[calc(100dvh-24px)] w-full max-w-lg overflow-y-auto rounded-2xl border border-[#403947] bg-[#1C1B1B] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#403947]/70 p-5">
          <div>
            <div className="font-mono text-[11px] font-bold uppercase tracking-[0.08em] text-[#DDB7FF]">Probex account</div>
            <h2 id="account-sell-title" className="mt-1 font-display text-xl font-bold text-[#F1EEF4]">Sell for USDC</h2>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-2 text-[#B0ABB5] hover:bg-white/5 hover:text-white" aria-label="Close sell dialog"><X size={20} /></button>
        </div>
        <div className="space-y-4 p-5">
          <p className="text-sm text-[#F1EEF4]">{question}</p>
          {!address ? (
            <button type="button" onClick={requestSignIn} className="min-h-[48px] w-full rounded-xl bg-[#DDB7FF] px-4 font-mono text-xs font-bold uppercase tracking-wider text-[#131313]">{label}</button>
          ) : loadError ? <p role="alert" className="text-sm text-[#FFB4AB]">{loadError}</p> : !chain ? (
            <p role="status" className="animate-pulse text-sm text-[#B0ABB5]">Reading your position from Arc…</p>
          ) : !chain.open ? (
            <p className="rounded-xl border border-[#403947] p-3 text-sm text-[#B0ABB5]">Trading is closed, so tokens can no longer be sold. A one-sided position waits for the result.</p>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2 font-mono text-xs">
                <div className="rounded-lg border border-[#403947] bg-[#131313] p-3"><span className="block font-sans text-[#B0ABB5]">You hold YES</span><strong className="text-[#4FDBC8]">{formatUsdc(chain.balances.yes, 'YES')}</strong></div>
                <div className="rounded-lg border border-[#403947] bg-[#131313] p-3"><span className="block font-sans text-[#B0ABB5]">You hold NO</span><strong className="text-[#F3A6C8]">{formatUsdc(chain.balances.no, 'NO')}</strong></div>
              </div>
              <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Token to sell">
                {(['YES', 'NO'] as const).map((t) => (
                  <button key={t} type="button" role="radio" aria-checked={token === t} disabled={busy || (t === 'YES' ? chain.balances.yes : chain.balances.no) === 0n}
                    onClick={() => { setToken(t); setAmount(''); setError(null); }}
                    className={`min-h-[44px] rounded-xl border text-sm font-bold disabled:opacity-40 ${token === t ? 'border-[#DDB7FF] bg-[#DDB7FF]/15 text-[#F1EEF4]' : 'border-[#403947] text-[#B0ABB5]'}`}>Sell {t}</button>
                ))}
              </div>
              <label htmlFor="account-sell-amount" className="block font-mono text-xs font-bold uppercase tracking-wider text-[#B0ABB5]">Tokens to sell</label>
              <div className="flex items-center rounded-xl border border-[#403947] bg-[#252229] p-3 focus-within:border-[#DDB7FF]">
                <input id="account-sell-amount" value={amount} onChange={(e) => { setAmount(e.target.value); setError(null); setResult(null); }} inputMode="decimal" placeholder="0.00"
                  className="min-w-0 flex-1 bg-transparent font-mono text-2xl font-bold text-[#F1EEF4] outline-none placeholder:text-[#B0ABB5]/30" />
                <button type="button" onClick={() => setAmount(formatUnits(held, 6))} className="rounded-lg border border-[#DDB7FF]/30 bg-[#DDB7FF]/10 px-3 py-2 font-mono text-xs font-bold text-[#DDB7FF]">MAX</button>
              </div>
              {plan ? (
                <div className="rounded-xl border border-[#4FDBC8]/30 bg-[#4FDBC8]/10 p-3 text-sm" aria-live="polite">
                  <strong className="text-[#4FDBC8]">You get at least ≈ {formatUsdc(plan.pairs)}</strong>
                  <span className="block text-xs text-[#B0ABB5]">After fees and a 2.5% price-move cushion. One confirmation covers the approval and the sale. The network fee is paid in USDC from this account.</span>
                </div>
              ) : null}
              <button type="button" onClick={() => void sell()} disabled={!enabled || busy}
                className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#DDB7FF] px-4 font-mono text-xs font-bold uppercase tracking-wider text-[#131313] disabled:cursor-not-allowed disabled:opacity-45">
                {busy ? <Loader2 size={16} className="animate-spin" /> : null}{busy ? 'Confirm in your account…' : label}
              </button>
            </div>
          )}
          {(validation || error) && (
            <div role="alert" className="flex gap-2 rounded-xl border border-[#FFB4AB]/30 bg-[#FFB4AB]/10 p-3 text-sm text-[#FFB4AB]"><AlertCircle size={16} className="mt-0.5 shrink-0" /><span>{error ?? validation}</span></div>
          )}
          {result ? <SendOutcome result={result} onSettled={() => void load()} /> : null}
        </div>
      </div>
    </div>
  );
}
