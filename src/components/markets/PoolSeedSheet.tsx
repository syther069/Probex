'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useAccount, usePublicClient, useWalletClient } from 'wagmi';
import type { Address, Hash } from 'viem';
import { AlertCircle, Loader2 } from 'lucide-react';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import { ARCSIGNAL_MARKET_V2_1_ABI, OUTCOME_TOKEN_V2_1_ABI, PREDICTION_MARKET_AMM_V2_1_ABI } from '@/lib/contracts-v2_1';
import { encodeCalls, MIN_SEED_USDC, mintFee, planSeed, planWithdraw, poolUneven, priceConfirmed, seedCalls, withdrawCalls, type ContractCall, type Held, type Pool } from '@/lib/pool-seed';
import { ARC_USDC_ADDRESS } from '@/lib/v2_1-trade';
import { formatUsdc, friendlyError, parseUsdc } from '@/lib/v2-trade-ui';
import { v2YesProbability } from '@/lib/market-insight';
import { assertOwnPool, assertWritable, sendCall } from '@/lib/market-trade';
import { useProbexAccount } from '@/lib/account/useProbexAccount';
import type { CallResult } from '@/lib/account/circle';
import { requestSignIn, tradeLocked } from '@/lib/account/quote';
import { spendable } from '@/lib/account/reserve';
import { SendOutcome } from '@/components/account/AccountTradeModal';
import Sheet from '@/components/ui/Sheet';
import { buttonClasses } from '@/components/ui/Button';
import { showTxToast } from '@/components/ui/TxToast';
import { useRefreshUsdcBalance } from '@/hooks/useArcUsdcBalance';
import { useWallet } from '@/hooks/useWallet';

const RESOLVED = 2;
type Chain = {
  open: boolean; settled: boolean; feeBps: bigint; yesToken: Address; noToken: Address; pool: Pool;
  shares: bigint; usdc: bigint; held: Held; pairs: bigint;
};

/** Add seed to a V2.1 or V3 market's pool, or take it back, from the connected wallet or the Probex account. */
export function PoolSeedSheet({ marketAddress, ammAddress, question, canAdd, onClose }: {
  marketAddress: Address; ammAddress: Address; question: string;
  /** False when trading has closed or this wallet is not offered Add seed: only taking seed back is shown. */
  canAdd: boolean;
  onClose: () => void;
}) {
  const trade = useTradeNetwork();
  const publicClient = usePublicClient({ chainId: trade.chain.id });
  const { address: walletAddress } = useAccount();
  const { data: walletClient } = useWalletClient();
  const { isWrongNetwork, switchChain } = useWallet();
  const refreshWalletBalance = useRefreshUsdcBalance();
  const account = useProbexAccount();
  const usingAccount = trade.accounts && account.address !== null;
  const address = usingAccount ? account.address ?? undefined : walletAddress;
  const [mode, setMode] = useState<'add' | 'withdraw'>(canAdd ? 'add' : 'withdraw');
  const [amount, setAmount] = useState('');
  /** The YES price of an uneven V3 pool that the owner said yes to. */
  const [confirmed, setConfirmed] = useState<number | null>(null);
  const [chain, setChain] = useState<Chain | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [step, setStep] = useState<{ at: number; of: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [result, setResult] = useState<CallResult | 'cancelled' | null>(null);

  const load = useCallback(async (): Promise<Chain | null> => {
    if (!publicClient || !address) return null;
    const m = { address: marketAddress, abi: ARCSIGNAL_MARKET_V2_1_ABI } as const;
    const p = { address: ammAddress, abi: PREDICTION_MARKET_AMM_V2_1_ABI } as const;
    const [open, paused, state, feeBps, yesToken, noToken, reserves, supply, shares] = await Promise.all([
      publicClient.readContract({ ...m, functionName: 'tradingOpen' }), publicClient.readContract({ ...m, functionName: 'exposurePaused' }),
      publicClient.readContract({ ...m, functionName: 'marketState' }), publicClient.readContract({ ...m, functionName: 'protocolFeeBps' }),
      publicClient.readContract({ ...m, functionName: 'yesToken' }), publicClient.readContract({ ...m, functionName: 'noToken' }),
      publicClient.readContract({ ...p, functionName: 'reserves' }), publicClient.readContract({ ...p, functionName: 'totalSupply' }),
      publicClient.readContract({ ...p, functionName: 'balanceOf', args: [address] }),
    ]);
    const held = (token: Address) => publicClient.readContract({ address: token, abi: OUTCOME_TOKEN_V2_1_ABI, functionName: 'balanceOf', args: [address] });
    const [usdc, yes, no] = await Promise.all([held(ARC_USDC_ADDRESS), held(yesToken), held(noToken)]);
    const next: Chain = {
      open: open && !paused, settled: Number(state) >= RESOLVED, feeBps: BigInt(feeBps), yesToken, noToken,
      pool: { yes: reserves[0], no: reserves[1], supply }, shares, usdc, held: { yes, no }, pairs: yes < no ? yes : no,
    };
    setChain(next);
    setLoadError(false);
    return next;
  }, [publicClient, address, marketAddress, ammAddress]);

  useEffect(() => { load().catch(() => setLoadError(true)); }, [load]);

  const raw = parseUsdc(amount);
  const amountRaw = raw ?? 0n;
  const guard = trade.version === 'v3' ? { price: { confirmed } } : {};
  const plan = chain ? planSeed({ amount: amountRaw, pool: chain.pool, pairsHeld: chain.pairs, ...guard }) : null;
  const cost = plan && chain ? plan.mint + mintFee(plan.mint, chain.feeBps) : 0n;
  const back = chain ? planWithdraw({ shares: chain.shares, pool: chain.pool, held: chain.held, settled: chain.settled }) : null;
  const price = chain ? v2YesProbability(chain.pool.yes, chain.pool.no) : null;
  const uneven = Boolean(chain && trade.version === 'v3' && poolUneven(chain.pool));
  const agreed = Boolean(chain && priceConfirmed(chain.pool, confirmed));
  const problem = !chain || mode !== 'add' ? null
    : !chain.open ? 'Trading on this market is closed or paused, so seed cannot be added.'
      : raw === null ? 'Enter a valid amount with up to 6 decimals.'
        : amountRaw > 0n && amountRaw < MIN_SEED_USDC ? 'The minimum is 1 USDC.'
          : uneven && !agreed ? null
            : amountRaw > 0n && !plan ? 'The price in this pool is too one-sided to add seed.'
              : cost > spendable(chain.usdc) ? `This needs ${formatUsdc(cost)}, plus 0.05 USDC kept for network fees. You have ${formatUsdc(chain.usdc)}.` : null;

  const run = async (build: (live: Chain) => ContractCall[] | null, title: string) => {
    if (usingAccount && account.status !== 'signed-in') { requestSignIn(); return; }
    if (!usingAccount && isWrongNetwork) { switchChain?.({ chainId: trade.chain.id }); return; }
    setError(null); setDone(null); setResult(null); setStep({ at: 0, of: 0 });
    try {
      // Built from a fresh read, so the amounts and the minimum match the pool as it is now.
      const live = await load();
      const calls = live && build(live);
      if (!calls?.length) throw new Error('The pool changed while you were looking at it. Check the numbers and try again.');
      if (usingAccount) {
        const sent = await account.send(encodeCalls(calls));
        setResult(sent);
        if (sent !== 'cancelled' && sent.status === 'success') setAmount('');
      } else {
        if (!walletClient || !publicClient || !address) throw new Error('Connect your wallet first.');
        const ctx = { trade, publicClient, walletClient, account: address };
        await assertWritable(ctx);
        if (trade.version === 'v3') await assertOwnPool({ trade, market: marketAddress, publicClient }, ammAddress);
        let hash: Hash | null = null;
        for (const [i, call] of calls.entries()) {
          setStep({ at: i + 1, of: calls.length });
          hash = (await sendCall(ctx, call)).hash;
        }
        setDone(title);
        setAmount('');
        showTxToast({ title, hash, explorer: trade.explorer });
      }
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setStep(null);
      void account.refreshBalance();
      void refreshWalletBalance();
      await load().catch(() => {});
    }
  };

  const add = () => run((live) => {
    const fresh = live.open ? planSeed({ amount: amountRaw, pool: live.pool, pairsHeld: live.pairs, ...guard }) : null;
    return fresh && address ? seedCalls({
      market: marketAddress, amm: ammAddress, yesToken: live.yesToken, noToken: live.noToken, account: address, plan: fresh, fee: mintFee(fresh.mint, live.feeBps),
    }) : null;
  }, 'Seed added');
  const withdraw = () => run((live) => {
    const fresh = planWithdraw({ shares: live.shares, pool: live.pool, held: live.held, settled: live.settled });
    return fresh && address ? withdrawCalls({ market: marketAddress, amm: ammAddress, account: address, plan: fresh }) : null;
  }, 'Seed taken back');

  const busy = step !== null || tradeLocked(result);
  const label = (idle: string) => (step === null ? idle : usingAccount ? 'Confirm in your account…' : step.of ? `Confirm in your wallet (${step.at} of ${step.of})…` : 'Checking the pool…');
  const extraSide = plan && plan.yes !== plan.no ? (plan.yes < plan.no ? { token: 'YES', left: amountRaw - plan.yes } : { token: 'NO', left: amountRaw - plan.no }) : null;
  const oneSided = back ? (back.left.yes > back.left.no ? { token: 'YES', left: back.left.yes } : { token: 'NO', left: back.left.no }) : null;

  return (
    <Sheet open onClose={onClose} title="Pool seed" description="The USDC that lets people trade this market">
      <div className="space-y-4">
        <p className="text-sm text-ink">{question}</p>
        {canAdd ? (
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="What to do">
            {(['add', 'withdraw'] as const).map((value) => (
              <button key={value} type="button" role="radio" aria-checked={mode === value} disabled={busy} onClick={() => { setMode(value); setError(null); setDone(null); setResult(null); }}
                className={`min-h-[44px] rounded-lg border text-sm font-semibold transition-colors duration-150 ${mode === value ? 'border-ink bg-sunken text-ink' : 'border-rule text-ink-2 hover:bg-sunken'}`}>{value === 'add' ? 'Add seed' : 'Take back'}</button>
            ))}
          </div>
        ) : null}
        {loadError && !chain ? <p role="alert" className="text-sm text-danger">Could not read the pool from Arc. Close this and try again in a moment.</p>
          : !chain ? <p role="status" className="animate-pulse text-sm text-ink-2">Reading the pool from Arc…</p>
            : mode === 'add' ? (
              <>
                <p className="text-sm text-ink-2">
                  {price === null ? 'This pool is empty. Your seed opens it at 50/50, and people can trade right away.' : `YES costs ${Math.round(price * 100)}¢ in this pool now. Your seed goes in at that price. If the price looks wrong, do not add seed.`}
                </p>
                {uneven && price !== null ? (
                  <label className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs text-ink">
                    <input type="checkbox" className="mt-0.5" checked={agreed} disabled={busy} onChange={(e) => setConfirmed(e.target.checked ? price : null)} />
                    <span>This price is far from 50/50. If it goes back towards 50/50, part of your seed is lost. I checked the price and want to add seed at YES {Math.round(price * 100)}¢.</span>
                  </label>
                ) : null}
                <label htmlFor="pool-seed-amount" className="block text-[13px] font-medium text-ink-2">Seed in USDC</label>
                <input id="pool-seed-amount" value={amount} onChange={(e) => { setAmount(e.target.value); setError(null); setDone(null); setResult(null); }} inputMode="decimal" placeholder="0.00" disabled={busy}
                  className="w-full rounded-lg border border-rule-strong bg-sunken px-3 py-2 font-mono text-2xl font-semibold text-ink outline-none placeholder:text-ink-3 focus-visible:ring-2 focus-visible:ring-cta/40 num" />
                <p className="text-xs text-ink-2">You have {formatUsdc(chain.usdc)}.{chain.pairs > 0n && !chain.settled ? ` You also hold ${formatUsdc(chain.pairs, 'YES + NO pairs')}, which are used first.` : ''}</p>
                {plan && !problem ? (
                  <div className="space-y-1 rounded-lg border border-rule bg-sunken p-3 text-sm" aria-live="polite">
                    <strong className="font-mono font-semibold text-ink num">You pay {formatUsdc(cost)}</strong>
                    <span className="block text-xs text-ink-2">Includes a {formatUsdc(cost - plan.mint)} fee. The network fee is extra.{usingAccount ? '' : ` Your wallet asks ${plan.mint > 0n ? 5 : 3} times. If you stop part way, come back here: Add seed carries on from there, and Take back returns your USDC.`}</span>
                    {extraSide ? <span className="block text-xs text-ink-2">About {formatUsdc(extraSide.left, extraSide.token)} stays in your wallet, because this pool is not at 50/50.</span> : null}
                  </div>
                ) : null}
                <p className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs text-ink">You can lose part or nearly all of the seed when traders pick the right side. You can take back what is left at any time.</p>
                <button type="button" onClick={() => void add()} disabled={busy || !plan || Boolean(problem)} className={`${buttonClasses('primary', 'lg')} w-full gap-2`}>
                  {busy ? <Loader2 size={16} className="animate-spin" /> : null}{label('Add seed')}
                </button>
              </>
            ) : back ? (
              <>
                <div className="space-y-1 rounded-lg border border-rule bg-sunken p-3 text-sm">
                  {back.redeem > 0n ? <strong className="font-mono font-semibold text-ink num">You get {formatUsdc(back.redeem)} now</strong> : <strong className="font-semibold text-ink">You get your YES and NO tokens</strong>}
                  <span className="block text-xs text-ink-2">
                    {chain.settled ? 'This market has its result. Take the tokens out here, then claim the winning ones on the market page.'
                      : oneSided && oneSided.left > 0n ? `You are also left with ${formatUsdc(oneSided.left, oneSided.token)}. They pay 1 USDC each if ${oneSided.token} wins and nothing if it loses.` : 'Everything comes back as USDC.'}
                  </span>
                  {chain.open && chain.shares > 0n ? <span className="block text-xs text-ink-2">If you own the whole pool, nobody can trade until seed is added again.</span> : null}
                </div>
                <button type="button" onClick={() => void withdraw()} disabled={busy} className={`${buttonClasses('primary', 'lg')} w-full gap-2`}>
                  {busy ? <Loader2 size={16} className="animate-spin" /> : null}{label('Take back all')}
                </button>
              </>
            ) : <p className="text-sm text-ink-2">You have no seed in this market.</p>}
        {problem || error ? <div role="alert" className="flex gap-2 rounded-lg border border-danger/40 bg-danger/10 p-3 text-sm text-danger"><AlertCircle size={16} className="mt-0.5 shrink-0" /><span>{error ?? problem}</span></div> : null}
        {done ? <p role="status" className="rounded-lg border border-success/40 bg-success/10 p-3 text-sm text-success">{done}.</p> : null}
        {result ? <SendOutcome result={result} onSettled={(r) => { setResult(r); void load().catch(() => {}); }} toastTitle={mode === 'add' ? 'Seed added' : 'Seed taken back'} /> : null}
      </div>
    </Sheet>
  );
}
