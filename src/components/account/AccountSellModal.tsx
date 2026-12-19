'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { usePublicClient } from 'wagmi';
import { formatUnits, type Address } from 'viem';
import { AlertCircle, Loader2 } from 'lucide-react';
import { arcChain } from '@/lib/contracts';
import { ARCSIGNAL_MARKET_V2_ABI, OUTCOME_TOKEN_V2_ABI, PREDICTION_MARKET_AMM_V2_ABI } from '@/lib/contracts-v2';
import { ARCSIGNAL_MARKET_V2_1_ABI, ARCSIGNAL_V2_1_ROUTER_ADDRESS } from '@/lib/contracts-v2_1';
import { planSell } from '@/lib/v2-market-math';
import { nowSeconds } from '@/lib/v2_1-trade';
import { SLIPPAGE_BPS, formatUsdc, friendlyError, parseUsdc } from '@/lib/v2-trade-ui';
import Sheet from '@/components/ui/Sheet';
import { buttonClasses } from '@/components/ui/Button';
import { useProbexAccount } from '@/lib/account/useProbexAccount';
import { sellCalls } from '@/lib/account/calls';
import type { CallResult } from '@/lib/account/circle';
import { requestSignIn, tradeLocked } from '@/lib/account/quote';
import { SendOutcome } from './AccountTradeModal';

type Chain = {
  open: boolean; yesToken: Address; noToken: Address; reserves: { yes: bigint; no: bigint };
  fees: { protocol: bigint; lp: bigint }; balances: { yes: bigint; no: bigint };
};

/** Sell YES or NO on a V2.1 market from the Probex account: approve + sell in one user operation. */
export function AccountSellModal({ marketAddress, ammAddress, question, onClose }: {
  marketAddress: Address; ammAddress: Address; question: string; onClose: () => void;
}) {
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
      }));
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
    <Sheet open onClose={onClose} title="Sell for USDC" description="From your Probex account">
        <div className="space-y-4">
          <p className="text-sm text-ink">{question}</p>
          {!address ? (
            <button type="button" onClick={requestSignIn} className={`${buttonClasses('primary', 'lg')} w-full`}>{label}</button>
          ) : loadError ? <p role="alert" className="text-sm text-danger">{loadError}</p> : !chain ? (
            <p role="status" className="animate-pulse text-sm text-ink-2">Reading your position from Arc…</p>
          ) : !chain.open ? (
            <p className="rounded-lg border border-rule p-3 text-sm text-ink-2">Trading is closed, so tokens can no longer be sold. A one-sided position waits for the result.</p>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2 font-mono text-xs">
                <div className="rounded-lg border border-rule bg-page p-3"><span className="block font-sans text-ink-2">You hold YES</span><strong className="text-yes">{formatUsdc(chain.balances.yes, 'YES')}</strong></div>
                <div className="rounded-lg border border-rule bg-page p-3"><span className="block font-sans text-ink-2">You hold NO</span><strong className="text-no">{formatUsdc(chain.balances.no, 'NO')}</strong></div>
              </div>
              <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Token to sell">
                {(['YES', 'NO'] as const).map((t) => (
                  <button key={t} type="button" role="radio" aria-checked={token === t} disabled={busy || (t === 'YES' ? chain.balances.yes : chain.balances.no) === 0n}
                    onClick={() => { setToken(t); setAmount(''); setError(null); }}
                    className={`min-h-[44px] rounded-lg border text-sm font-semibold transition-colors duration-150 disabled:opacity-40 ${token === t ? (t === 'YES' ? 'border-yes bg-yes-subtle text-yes' : 'border-no bg-no-subtle text-no') : 'border-rule text-ink-2 hover:bg-sunken'}`}>Sell {t}</button>
                ))}
              </div>
              <label htmlFor="account-sell-amount" className="block text-[13px] font-medium text-ink-2">Tokens to sell</label>
              <div className="flex items-center gap-2 rounded-lg border border-rule-strong bg-sunken px-3 py-2 focus-within:border-ink-2 focus-within:ring-2 focus-within:ring-cta/40">
                <input id="account-sell-amount" value={amount} onChange={(e) => { setAmount(e.target.value); setError(null); setResult(null); }} inputMode="decimal" placeholder="0.00"
                  className="min-w-0 flex-1 bg-transparent font-mono text-2xl font-semibold text-ink outline-none placeholder:text-ink-3 num" />
                <button type="button" onClick={() => setAmount(formatUnits(held, 6))} className="h-9 rounded-md border border-rule-strong px-3 text-sm font-medium text-ink-2 hover:bg-sunken hover:text-ink">Max</button>
              </div>
              {plan ? (
                <div className="rounded-lg border border-rule bg-sunken p-3 text-sm" aria-live="polite">
                  <strong className="font-mono font-semibold text-ink num">You get at least ≈ {formatUsdc(plan.pairs)}</strong>
                  <span className="block text-xs text-ink-2">After fees and a 2.5% price-move cushion. One confirmation covers the approval and the sale. The network fee is paid in USDC from this account.</span>
                </div>
              ) : null}
              <button type="button" onClick={() => void sell()} disabled={!enabled || busy || tradeLocked(result)}
                className={`${buttonClasses('primary', 'lg')} w-full gap-2`}>
                {busy ? <Loader2 size={16} className="animate-spin" /> : null}{busy ? 'Confirm in your account…' : label}
              </button>
            </div>
          )}
          {(validation || error) && (
            <div role="alert" className="flex gap-2 rounded-lg border border-danger/40 bg-danger/10 p-3 text-sm text-danger"><AlertCircle size={16} className="mt-0.5 shrink-0" /><span>{error ?? validation}</span></div>
          )}
          {result ? <SendOutcome result={result} onSettled={(r) => { setResult(r); void load(); }} toastTitle={`Sold ${token}`} /> : null}
        </div>
    </Sheet>
  );
}
