'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useAccount, usePublicClient, useWalletClient } from 'wagmi';
import { formatUnits, type Address, type Hash } from 'viem';
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { showTxToast } from '@/components/ui/TxToast';
import { arcChain } from '@/lib/contracts';
import { ARCSIGNAL_MARKET_V2_ABI, OUTCOME_TOKEN_V2_ABI, PREDICTION_MARKET_AMM_V2_ABI } from '@/lib/contracts-v2';
import { planSell } from '@/lib/v2-market-math';
import { centsOf } from '@/lib/market-facts';
import { v2YesProbability } from '@/lib/market-insight';
import { ARCSIGNAL_MARKET_V2_1_ABI, ARCSIGNAL_ROUTER_V2_1_ABI, ARCSIGNAL_V2_1_ROUTER_ADDRESS } from '@/lib/contracts-v2_1';
import { planApproval, sellConfirmations } from '@/lib/approval-plan';
import { routerSellArgs } from '@/lib/v2_1-trade';
import { PlainError, SLIPPAGE_BPS, SLIPPAGE_LABEL, formatUsdc, friendlyError, parseUsdc } from '@/lib/v2-trade-ui';
import { useAfterTrade } from '@/hooks/usePortfolio';
import { useWallet } from '@/hooks/useWallet';
import Sheet from '@/components/ui/Sheet';

type Token = 'YES' | 'NO';
type Step = 'idle' | 'approving' | 'swapping' | 'merging' | 'success';
type Chain = {
  open: boolean;
  yesToken: Address;
  noToken: Address;
  reserves: { yes: bigint; no: bigint };
  fees: { protocol: bigint; lp: bigint };
  balances: { yes: bigint; no: bigint };
  v21: boolean;
  allowances: { yes: bigint; no: bigint };
};

export function SellPositionModal({ marketAddress, ammAddress, question, onClose }: {
  marketAddress: Address;
  ammAddress: Address;
  question: string;
  onClose: () => void;
}) {
  const { address } = useAccount();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient({ chainId: arcChain.id });
  const { isWrongNetwork, switchChain } = useWallet();
  const [chain, setChain] = useState<Chain | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [token, setToken] = useState<Token>('YES');
  const [amount, setAmount] = useState('');
  const [step, setStep] = useState<Step>('idle');
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<Hash | null>(null);
  const [exactApproval, setExactApproval] = useState(false);
  const afterTrade = useAfterTrade();

  // Read everything from chain: indexed status can lag, and prices must be live.
  const load = useCallback(async () => {
    if (!publicClient || !address) return null;
    const read = (fn: 'marketStateIsOpen' | 'exposurePaused' | 'yesToken' | 'noToken') =>
      publicClient.readContract({ address: marketAddress, abi: ARCSIGNAL_MARKET_V2_ABI, functionName: fn });
    const [open, paused, yesToken, noToken, reserves, protocolFee, lpFee] = await Promise.all([
      read('marketStateIsOpen'), read('exposurePaused'), read('yesToken'), read('noToken'),
      publicClient.readContract({ address: ammAddress, abi: PREDICTION_MARKET_AMM_V2_ABI, functionName: 'reserves' }),
      publicClient.readContract({ address: ammAddress, abi: PREDICTION_MARKET_AMM_V2_ABI, functionName: 'protocolFeeBps' }),
      publicClient.readContract({ address: ammAddress, abi: PREDICTION_MARKET_AMM_V2_ABI, functionName: 'lpFeeBps' }),
    ]);
    const balanceOf = (t: Address) => publicClient.readContract({ address: t, abi: OUTCOME_TOKEN_V2_ABI, functionName: 'balanceOf', args: [address] });
    const [yesBal, noBal] = await Promise.all([balanceOf(yesToken as Address), balanceOf(noToken as Address)]);
    // Only V2.1 markets have tradingCutoff; they sell through the router, older ones through the AMM.
    const v21 = ARCSIGNAL_V2_1_ROUTER_ADDRESS !== null && await publicClient
      .readContract({ address: marketAddress, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'tradingCutoff' })
      .then(() => true, () => false);
    const spender = v21 && ARCSIGNAL_V2_1_ROUTER_ADDRESS ? ARCSIGNAL_V2_1_ROUTER_ADDRESS : ammAddress;
    const allowanceOf = (t: Address) => publicClient.readContract({ address: t, abi: OUTCOME_TOKEN_V2_ABI, functionName: 'allowance', args: [address, spender] });
    const [yesAllow, noAllow] = await Promise.all([allowanceOf(yesToken as Address), allowanceOf(noToken as Address)]);
    const next: Chain = {
      open: Boolean(open) && !paused,
      yesToken: yesToken as Address,
      noToken: noToken as Address,
      reserves: { yes: reserves[0], no: reserves[1] },
      fees: { protocol: BigInt(protocolFee), lp: BigInt(lpFee) },
      balances: { yes: yesBal, no: noBal },
      v21,
      allowances: { yes: yesAllow, no: noAllow },
    };
    setChain(next);
    return next;
  }, [address, ammAddress, marketAddress, publicClient]);

  useEffect(() => {
    load().then((c) => {
      if (c && c.balances.yes === 0n && c.balances.no > 0n) setToken('NO');
    }).catch(() => setLoadError('Could not read your position from Arc. Please try again in a moment.'));
  }, [load]);

  const held = chain ? (token === 'YES' ? chain.balances.yes : chain.balances.no) : 0n;
  const pairsHeld = chain ? (chain.balances.yes < chain.balances.no ? chain.balances.yes : chain.balances.no) : 0n;
  const parsed = parseUsdc(amount);
  const amountRaw = parsed ?? 0n;
  const plan = chain && chain.open && amountRaw > 0n && amountRaw <= held
    ? planSell({
      amount: amountRaw,
      reserveHeld: token === 'YES' ? chain.reserves.yes : chain.reserves.no,
      reserveOther: token === 'YES' ? chain.reserves.no : chain.reserves.yes,
      protocolFeeBps: chain.fees.protocol,
      lpFeeBps: chain.fees.lp,
      slippageBps: SLIPPAGE_BPS,
    })
    : null;
  const validation = !chain ? null
    : !chain.open ? null
      : amount.length > 0 && parsed === null ? 'Enter a valid amount with up to 6 decimals.'
        : amountRaw > held ? `You only hold ${formatUsdc(held, token)}.`
          : amountRaw > 0n && !plan ? 'This amount is too small to sell.'
            : null;
  const heldAllowance = chain ? (token === 'YES' ? chain.allowances.yes : chain.allowances.no) : 0n;
  const approvalNeeded = chain && plan
    ? planApproval({ allowance: heldAllowance, needed: chain.v21 ? amountRaw : plan.swapIn, exact: exactApproval }).needsApproval
    : false;
  const confirmations = chain ? sellConfirmations({ v21: chain.v21, needsApproval: approvalNeeded }) : 0;
  const busy = step !== 'idle' && step !== 'success';

  async function send(write: () => Promise<Hash>, failMessage: string, movesMoney = false) {
    const hash = await write();
    if (movesMoney) afterTrade.sent(hash);
    const receipt = await publicClient!.waitForTransactionReceipt({ hash }).catch(() => {
      throw new PlainError('Your transaction was sent, but Arc has not confirmed it here yet. Check your Portfolio before you try again.');
    });
    if (receipt.status !== 'success') throw new Error(failMessage);
    return hash;
  }

  /** The last transaction of a sale or a merge is on chain: show it everywhere and have it saved. */
  async function done(hash: Hash) {
    setTxHash(hash);
    setStep('success');
    setAmount('');
    void afterTrade.confirmed(hash);
    await load();
  }

  async function run(action: 'sell' | 'merge') {
    if (isWrongNetwork) { switchChain?.({ chainId: arcChain.id }); return; }
    if (!walletClient || !address || !publicClient) return;
    try {
      setError(null);
      const live = await load();
      if (!live) throw new Error('Wallet not connected.');
      let lastHash: Hash;
      if (action === 'merge') {
        const pairs = live.balances.yes < live.balances.no ? live.balances.yes : live.balances.no;
        if (pairs <= 0n) throw new Error('You need both YES and NO tokens to merge.');
        setStep('merging');
        lastHash = await send(() => walletClient.writeContract({
          account: address, chain: arcChain, address: marketAddress, abi: ARCSIGNAL_MARKET_V2_ABI,
          functionName: 'redeemPairs', args: [pairs, address],
        }), 'Merge failed on-chain.', true);
        showTxToast({ title: `Merged ${formatUsdc(pairs, 'pairs')} into ${formatUsdc(pairs)}.`, hash: lastHash });
      } else {
        if (!live.open) throw new Error('MarketUnavailable');
        const sellYes = token === 'YES';
        const fresh = planSell({
          amount: amountRaw,
          reserveHeld: sellYes ? live.reserves.yes : live.reserves.no,
          reserveOther: sellYes ? live.reserves.no : live.reserves.yes,
          protocolFeeBps: live.fees.protocol,
          lpFeeBps: live.fees.lp,
          slippageBps: SLIPPAGE_BPS,
        });
        if (!fresh) throw new Error('This amount is too small to sell.');
        const heldToken = sellYes ? live.yesToken : live.noToken;
        // V2.1 market (only V2.1 has tradingCutoff): one router call with a deadline instead of swap + merge.
        if (live.v21 && ARCSIGNAL_V2_1_ROUTER_ADDRESS) {
          const router = ARCSIGNAL_V2_1_ROUTER_ADDRESS;
          const routerAllowance = await publicClient.readContract({ address: heldToken, abi: OUTCOME_TOKEN_V2_ABI, functionName: 'allowance', args: [address, router] });
          const routerApproval = planApproval({ allowance: routerAllowance, needed: amountRaw, exact: exactApproval });
          if (routerApproval.needsApproval) {
            setStep('approving');
            await send(() => walletClient.writeContract({
              account: address, chain: arcChain, address: heldToken, abi: OUTCOME_TOKEN_V2_ABI,
              functionName: 'approve', args: [router, routerApproval.approveAmount],
            }), 'Approval failed on-chain.');
          }
          const quotedSwapOut = await publicClient.readContract({
            address: ammAddress, abi: PREDICTION_MARKET_AMM_V2_ABI, functionName: 'quoteExactInput', args: [sellYes, fresh.swapIn],
          });
          setStep('swapping');
          lastHash = await send(() => walletClient.writeContract({
            account: address, chain: arcChain, address: router, abi: ARCSIGNAL_ROUTER_V2_1_ABI, functionName: 'sell',
            args: routerSellArgs({
              market: marketAddress, isYes: sellYes, tokensIn: amountRaw, swapIn: fresh.swapIn, quotedSwapOut,
              recipient: address, nowSec: Math.floor(Date.now() / 1000),
            }),
          }), 'Router sell failed on-chain.', true);
          showTxToast({ title: `Sold for about ${formatUsdc(fresh.pairs)}.`, hash: lastHash });
          await done(lastHash);
          return;
        }
        const allowance = await publicClient.readContract({ address: heldToken, abi: OUTCOME_TOKEN_V2_ABI, functionName: 'allowance', args: [address, ammAddress] });
        const ammApproval = planApproval({ allowance, needed: fresh.swapIn, exact: exactApproval });
        if (ammApproval.needsApproval) {
          setStep('approving');
          await send(() => walletClient.writeContract({
            account: address, chain: arcChain, address: heldToken, abi: OUTCOME_TOKEN_V2_ABI,
            functionName: 'approve', args: [ammAddress, ammApproval.approveAmount],
          }), 'Approval failed on-chain.');
        }
        setStep('swapping');
        await send(() => walletClient.writeContract({
          account: address, chain: arcChain, address: ammAddress, abi: PREDICTION_MARKET_AMM_V2_ABI,
          functionName: sellYes ? 'swapExactYesForNo' : 'swapExactNoForYes', args: [fresh.swapIn, fresh.minOut, address],
        }), 'Swap failed on-chain.');
        setStep('merging');
        lastHash = await send(() => walletClient.writeContract({
          account: address, chain: arcChain, address: marketAddress, abi: ARCSIGNAL_MARKET_V2_ABI,
          functionName: 'redeemPairs', args: [fresh.pairs, address],
        }), 'Merge into USDC failed on-chain. Your tokens are safe; try "Merge" again.');
        showTxToast({ title: `Sold for ${formatUsdc(fresh.pairs)}.`, hash: lastHash });
      }
      await done(lastHash);
    } catch (err) {
      const message = friendlyError(err);
      setError(message);
      setStep('idle');
      toast.error(message);
    }
  }

  const pricePerToken = plan && amountRaw > 0n ? Number(plan.pairs) / Number(amountRaw) : null;

  return (
    <Sheet
      open
      onClose={onClose}
      title="Sell for USDC"
      description="Turn your shares back into USDC before the result"
      footer={(chain?.open || error) && (
        <div className="space-y-3">
          {(validation || error) && (
            <div role="alert" className="flex gap-2 rounded-xl border border-danger/30 bg-danger/10 p-3 text-sm text-danger">
              <AlertCircle size={16} className="mt-0.5 shrink-0" /><span>{error ?? validation}</span>
            </div>
          )}
          {chain?.open && (
            <button type="button" onClick={() => void run('sell')} disabled={busy || (!isWrongNetwork && (!plan || Boolean(validation) || !walletClient))}
              className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full bg-cta px-4 text-sm font-semibold text-on-cta transition disabled:cursor-not-allowed disabled:opacity-45">
              {busy ? <Loader2 size={16} className="animate-spin" /> : null}
              {step === 'approving' ? 'Approve in your wallet…' : step === 'swapping' || step === 'merging' ? 'Confirm in your wallet, then wait for Arc…' : isWrongNetwork ? `Switch to ${arcChain.name}` : `Sell ${token}`}
            </button>
          )}
        </div>
      )}
    >
        <div className="space-y-4">
          <p className="text-sm text-ink">{question}</p>
          {loadError ? <p role="alert" className="text-sm text-danger">{loadError}</p> : !chain ? (
            <p role="status" className="animate-pulse text-sm text-ink-2">Reading your position from Arc…</p>
          ) : (
            <>
              <dl className="grid grid-cols-2 gap-2 text-[13px]">
                {(['YES', 'NO'] as const).map((t) => (
                  <div key={t} className="rounded-xl border border-rule bg-sunken p-3">
                    <dt className="text-xs text-ink-2">You hold</dt>
                    <dd className={`mt-0.5 font-mono font-semibold num ${t === 'YES' ? 'text-yes' : 'text-no'}`}>{formatUsdc(t === 'YES' ? chain.balances.yes : chain.balances.no, `${t} shares`)}</dd>
                  </div>
                ))}
              </dl>

              {chain.open ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Side to sell">
                    {(['YES', 'NO'] as const).map((t) => {
                      const bal = t === 'YES' ? chain.balances.yes : chain.balances.no;
                      return <button key={t} type="button" role="radio" aria-checked={token === t} disabled={bal === 0n || busy}
                        onClick={() => { setToken(t); setAmount(''); setError(null); }}
                        className={`min-h-[48px] rounded-xl border px-4 text-sm font-bold transition disabled:opacity-40 ${token === t ? (t === 'YES' ? 'border-yes bg-yes text-on-yes' : 'border-no bg-no text-on-no') : 'border-rule bg-sunken text-ink-2 hover:text-ink'}`}>
                        {t} <span className="font-mono num">{centsOf(v2YesProbability(chain.reserves.yes, chain.reserves.no), t) ?? '…'}</span>
                      </button>;
                    })}
                  </div>
                  <label htmlFor="sell-amount" className="block text-[13px] font-medium text-ink-2">{token} shares to sell</label>
                  <div className="flex items-center rounded-xl border border-rule bg-sunken p-3 focus-within:border-ink">
                    <input id="sell-amount" value={amount} onChange={(e) => { setAmount(e.target.value); setError(null); }} type="number" min="0" step="0.01" placeholder="0.00" className="min-w-0 flex-1 bg-transparent font-mono text-2xl font-bold text-ink outline-none placeholder:text-ink-2/30" />
                    <button type="button" onClick={() => setAmount(formatUnits(held, 6))} className="rounded-lg border border-rule-strong bg-sunken px-3 py-2 font-mono text-xs font-bold text-ink">MAX</button>
                  </div>
                  {plan ? (
                    <dl className="space-y-2 rounded-xl border border-rule bg-sunken p-4 text-[13px]" aria-live="polite">
                      <div className="flex justify-between gap-3"><dt className="text-ink-2">You sell</dt><dd className="font-mono font-semibold text-ink num">{formatUsdc(amountRaw, `${token} shares`)}</dd></div>
                      <div className="flex justify-between gap-3"><dt className="text-ink-2">You get at least</dt><dd className="font-mono font-semibold text-success num">{formatUsdc(plan.pairs)}</dd></div>
                      <div className="flex justify-between gap-3"><dt className="text-ink-2">Per share, with fees</dt><dd className="font-mono text-ink num">{centsOf(pricePerToken, 'YES') ?? '—'}</dd></div>
                      <p className="border-t border-rule pt-2 text-xs text-ink-2">Includes a {SLIPPAGE_LABEL} cushion for price moves. A tiny leftover of {token === 'YES' ? 'NO' : 'YES'} can stay in your wallet.</p>
                    </dl>
                  ) : null}
                  <label className="flex items-start gap-2 text-xs text-ink-2">
                    <input type="checkbox" checked={exactApproval} onChange={(e) => setExactApproval(e.target.checked)} disabled={busy} className="mt-0.5" />
                    <span>Approve this exact amount only. By default the app asks once for up to 5× this sale, so your next sales need fewer wallet confirmations.</span>
                  </label>
                  {plan ? (
                    <p className="text-xs text-ink-2" aria-live="polite">
                      {confirmations === 1 ? 'This sale needs 1 wallet confirmation.' : `This sale needs ${confirmations} wallet confirmations.`}{' '}
                      {chain.v21
                        ? approvalNeeded ? 'First an approval, then the sale. Later sales of this token need only the sale.' : 'Your approval is already in place, so only the sale is needed.'
                        : approvalNeeded ? 'Approval, swap, then merge into USDC.' : 'Swap, then merge into USDC.'}
                    </p>
                  ) : (
                    <p className="text-xs text-ink-2">Enter an amount to see how many wallet confirmations the sale needs.</p>
                  )}
                </div>
              ) : (
                <p className="rounded-xl border border-rule p-3 text-sm text-ink-2">
                  Trading is closed, so shares can no longer be sold. You can still turn matching YES and NO shares back into USDC. A one-sided position waits for the result.
                </p>
              )}

              {pairsHeld > 0n ? (
                <button type="button" onClick={() => void run('merge')} disabled={busy || !walletClient}
                  className="flex min-h-[44px] w-full items-center justify-center rounded-full border border-rule-strong px-4 text-sm font-semibold text-ink hover:bg-sunken disabled:opacity-45">
                  Turn {formatUsdc(pairsHeld, 'YES and NO')} into {formatUsdc(pairsHeld)}
                </button>
              ) : null}
            </>
          )}

          {txHash && (
            <a href={`${arcChain.blockExplorers.default.url}/tx/${txHash}`} target="_blank" rel="noreferrer" className="flex items-center gap-2 rounded-xl border border-yes/40 bg-yes-subtle p-3 text-sm font-semibold text-yes">
              <CheckCircle2 size={16} /> Done · View transaction
            </a>
          )}
        </div>
    </Sheet>
  );
}
