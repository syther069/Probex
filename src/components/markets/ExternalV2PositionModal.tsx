'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useAccount, usePublicClient, useWalletClient } from 'wagmi';
import { formatUnits, parseSignature, parseUnits, type Address, type Hash } from 'viem';
import { AlertCircle, ArrowRight, CheckCircle2, DollarSign, Loader2, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { showTxToast } from '@/components/ui/TxToast';
import type { ArcSignalLiveMarket } from '@/lib/markets/liveMarketTypes';
import { arcChain } from '@/lib/contracts';
import { USDC_ABI, USDC_ADDRESS } from '@/lib/usdc';
import { ARCSIGNAL_MARKET_V2_ABI, OUTCOME_TOKEN_V2_ABI, PREDICTION_MARKET_AMM_V2_ABI } from '@/lib/contracts-v2';
import { quoteV2ExactInput } from '@/lib/v2-market-math';
import { positionPreview, sideBuysYes, v2PoolUnfunded } from '@/lib/market-insight';
import { PlainError, SLIPPAGE_BPS, formatUsdc, friendlyError, parseUsdc } from '@/lib/v2-trade-ui';
import { spendable } from '@/lib/account/reserve';
import { MIN_TRADE_TEXT, MIN_TRADE_USDC } from '@/lib/trade-limits';
import { useWallet } from '@/hooks/useWallet';
import { useArcUsdcBalance } from '@/hooks/useArcUsdcBalance';
import { useAfterTrade } from '@/hooks/usePortfolio';
import { useFundUSDCModalLoader } from '@/hooks/useFundUSDCModalLoader';
import { useDialogFocus as useTradingDialog } from '@/components/ui/useDialog';
import { ARCSIGNAL_MARKET_V2_1_ABI, ARCSIGNAL_ROUTER_V2_1_ABI, ARCSIGNAL_V2_1_ROUTER_ADDRESS } from '@/lib/contracts-v2_1';
import { nowSeconds, randomNonce, receiveAuthorizationTypedData, routerBuyArgs } from '@/lib/v2_1-trade';
import { approvalAmount as approvalAmountFor } from '@/lib/approval-plan';
import { positionCopy, PositionPreview } from './PositionPreview';
import type { Token } from '@/lib/market-display';

type PositionSide = 'FOLLOW' | 'FADE';
type Step = 'idle' | 'approving-usdc' | 'minting' | 'approving-outcome' | 'signing' | 'swapping' | 'success';

const BPS = 10_000n;

function isAddress(value: string | undefined): value is Address {
  return Boolean(value && /^0x[a-fA-F0-9]{40}$/.test(value));
}

export function ExternalV2PositionModal({
  market,
  initialSide,
  quickBetLimit,
  aiPick = null,
  onClose,
}: {
  market: ArcSignalLiveMarket;
  /** A real ArcSignal AI pick, for the "follows the AI" hint. Not market.aiSuggestedSide (the on-chain thesis side). */
  aiPick?: Token | null;
  initialSide: PositionSide;
  /** Quick-bet limit in USDC: pre-fills the amount and is also a hard ceiling. */
  quickBetLimit?: number;
  onClose: () => void;
}) {
  const amountCap = quickBetLimit;
  const dialogRef = useTradingDialog(true, onClose);
  const [amount, setAmount] = useState(quickBetLimit ? String(quickBetLimit) : '');
  const [side, setSide] = useState<PositionSide>(initialSide);
  const [step, setStep] = useState<Step>('idle');
  const [error, setError] = useState<string | null>(null);
  const [reserves, setReserves] = useState<{ yes: bigint; no: bigint } | null>(null);
  const [fees, setFees] = useState<{ protocol: bigint; lp: bigint } | null>(null);
  const [tokenAddresses, setTokenAddresses] = useState<{ yes: Address; no: Address } | null>(null);
  const [txHash, setTxHash] = useState<Hash | null>(null);
  const [fundingOpen, setFundingOpen] = useState(false);
  // Approving a small budget once (5x this trade) lets repeat trades skip two of the four
  // wallet confirmations. Never unlimited; users can opt into exact-amount approvals.
  const [exactApproval, setExactApproval] = useState(false);
  // V2.1 market (detected on chain): trade through the router with one USDC signature and a deadline.
  const [v21, setV21] = useState<{ protocolFeeBps: bigint; tradingOpen: boolean } | null>(null);
  const { address } = useAccount();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient({ chainId: arcChain.id });
  const { isWrongNetwork, switchChain } = useWallet();
  const { erc20Raw, refetch: refetchWalletUsdc } = useArcUsdcBalance(address);
  const { FundUSDCModal, loadFundUSDCModal } = useFundUSDCModalLoader();
  const afterTrade = useAfterTrade();
  // Probex's own market, not one mirrored from another venue.
  const ownMarket = market.source === 'internal';

  const marketAddress = market.arcSettlement?.marketAddress;
  const ammAddress = market.arcSettlement?.ammAddress;
  const readyAddresses = isAddress(marketAddress) && isAddress(ammAddress);
  const parsedAmount = parseUsdc(amount);
  const amountRaw = parsedAmount ?? 0n;
  const invalidAmount = amount.length > 0 && parsedAmount === null;
  const balance = erc20Raw ?? 0n;
  // FOLLOW always backs the AI's pick; the token it buys depends on that pick.
  const buysYes = sideBuysYes(side, market.aiSuggestedSide);
  const tokenLabel: Token = buysYes ? 'YES' : 'NO';
  const copy = positionCopy({ token: tokenLabel, aiPick });

  useEffect(() => {
    if (!publicClient) return;
    let cancelled = false;
    void (async () => {
      try {
        const mAddr = marketAddress as Address;
        const aAddr = ammAddress as Address;
        const [state, yesToken, noToken, reserveValues, protocolFeeBps, lpFeeBps] = await Promise.all([
          publicClient.readContract({ address: mAddr, abi: ARCSIGNAL_MARKET_V2_ABI, functionName: 'marketState' }),
          publicClient.readContract({ address: mAddr, abi: ARCSIGNAL_MARKET_V2_ABI, functionName: 'yesToken' }),
          publicClient.readContract({ address: mAddr, abi: ARCSIGNAL_MARKET_V2_ABI, functionName: 'noToken' }),
          publicClient.readContract({ address: aAddr, abi: PREDICTION_MARKET_AMM_V2_ABI, functionName: 'reserves' }),
          publicClient.readContract({ address: aAddr, abi: PREDICTION_MARKET_AMM_V2_ABI, functionName: 'protocolFeeBps' }),
          publicClient.readContract({ address: aAddr, abi: PREDICTION_MARKET_AMM_V2_ABI, functionName: 'lpFeeBps' }),
        ]);
        if (cancelled) return;
        setTokenAddresses({ yes: yesToken as Address, no: noToken as Address });
        setReserves({ yes: reserveValues[0], no: reserveValues[1] });
        setFees({ protocol: BigInt(protocolFeeBps), lp: BigInt(lpFeeBps) });
        if (Number(state) !== 0) setError('This Arc V2 market is not open for new positions.');
        try {
          // Only V2.1 markets have tradingOpen/protocolFeeBps; on a V2 market these calls revert.
          const [open, feeBps] = await Promise.all([
            publicClient.readContract({ address: mAddr, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'tradingOpen' }),
            publicClient.readContract({ address: mAddr, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName: 'protocolFeeBps' }),
          ]);
          if (cancelled) return;
          setV21({ protocolFeeBps: BigInt(feeBps), tradingOpen: Boolean(open) });
          if (!open) setError('Trading on this market has closed (it stops shortly before the market closes).');
        } catch {
          // A V2 market: keep the existing flow.
        }
      } catch {
        // No made-up prices or token addresses: without live data the trade stays disabled.
        if (!cancelled) setError('Could not read live market data from Arc. Please try again in a moment.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ammAddress, marketAddress, publicClient, readyAddresses, market]);

  let quote = 0n;
  // V2.1 charges the protocol fee in USDC on mint, so the pairs minted are a little less than the USDC paid.
  const mintPairs = v21 ? amountRaw * BPS / (BPS + v21.protocolFeeBps) : amountRaw;
  if (reserves && fees && amountRaw > 0n) {
    const inputTokenReserve = buysYes ? reserves.no : reserves.yes;
    const outputTokenReserve = buysYes ? reserves.yes : reserves.no;
    quote = quoteV2ExactInput({
      amountIn: mintPairs,
      reserveIn: inputTokenReserve,
      reserveOut: outputTokenReserve,
      protocolFeeBps: fees.protocol,
      lpFeeBps: fees.lp,
    });
  }

  const finalExposure = mintPairs + quote;
  const preview = amountRaw > 0n && quote > 0n
    ? positionPreview(Number(formatUnits(amountRaw, 6)), Number(formatUnits(finalExposure, 6)))
    : null;
  const minOut = quote * (BPS - SLIPPAGE_BPS) / BPS;
  const hasLiquidity = Boolean(reserves && !v2PoolUnfunded(reserves.yes, reserves.no));
  const needsFunding = amountRaw > 0n && erc20Raw !== null && amountRaw > balance;
  const overCap = amountCap !== undefined && amountRaw > parseUnits(String(amountCap), 6);
  const validation = invalidAmount
    ? 'Enter a valid USDC amount with up to 6 decimals.'
    : overCap
      ? `This is above your ${amountCap} USDC quick-bet limit. Lower the amount, or open the regular trade box to bet more.`
    : amountRaw > 0n && amountRaw < MIN_TRADE_USDC
      ? MIN_TRADE_TEXT
      : needsFunding
        ? 'Insufficient ERC-20 USDC balance.'
        : !hasLiquidity
          ? (reserves ? 'This market has no USDC in its pool yet, so it cannot be traded.' : 'Calculating live market pricing...')
          : null;
  const v21Blocked = v21 !== null && (!v21.tradingOpen || !ARCSIGNAL_V2_1_ROUTER_ADDRESS);
  const canSubmit = Boolean(walletClient && address && publicClient && tokenAddresses && amountRaw >= MIN_TRADE_USDC && !validation && !isWrongNetwork && step === 'idle' && !v21Blocked);

  const accent = side === 'FOLLOW'
    ? { text: 'text-yes', bg: 'bg-yes', soft: 'bg-yes-subtle', border: 'border-yes/40' }
    : { text: 'text-no', bg: 'bg-no', soft: 'bg-no-subtle', border: 'border-no/40' };

  async function placePosition() {
    let confirmedHash: Hash | null = null;
    if (isWrongNetwork) {
      switchChain?.({ chainId: arcChain.id });
      return;
    }
    if (!canSubmit || !publicClient || !walletClient || !address || !tokenAddresses) {
      const message = validation ?? 'Connect wallet and enter an amount.';
      setError(message);
      toast.error(message);
      return;
    }

    try {
      setError(null);
      const freshBalance = await publicClient.readContract({
        address: USDC_ADDRESS,
        abi: USDC_ABI,
        functionName: 'balanceOf',
        args: [address],
      });
      if (freshBalance < amountRaw) throw new Error('Insufficient USDC balance for this position.');

      const approvalAmount = approvalAmountFor(amountRaw, exactApproval);
      const mAddr = readyAddresses ? (marketAddress as Address) : undefined;
      const aAddr = readyAddresses ? (ammAddress as Address) : undefined;
      const bytecode = mAddr ? await publicClient.getBytecode({ address: mAddr }).catch(() => null) : null;
      if (bytecode && bytecode !== '0x' && mAddr && v21 && ARCSIGNAL_V2_1_ROUTER_ADDRESS) {
        // V2.1: one EIP-3009 signature (no approval transaction) and one router call with a deadline.
        const router = ARCSIGNAL_V2_1_ROUTER_ADDRESS;
        const [, quotedOut] = await publicClient.readContract({
          address: router, abi: ARCSIGNAL_ROUTER_V2_1_ABI, functionName: 'quoteBuy', args: [mAddr, buysYes, amountRaw],
        });
        if (quotedOut <= 0n) throw new Error('AMM liquidity is too thin for this position.');
        const nowSec = nowSeconds();
        const nonce = randomNonce();
        const typed = receiveAuthorizationTypedData({ from: address, router, value: amountRaw, chainId: arcChain.id, nowSec, nonce });
        setStep('signing');
        const signature = await walletClient.signTypedData({ account: address, ...typed });
        const { r, s: sigS, v, yParity } = parseSignature(signature);
        const args = routerBuyArgs({ market: mAddr, buyYes: buysYes, usdcIn: amountRaw, quotedOut, recipient: address, nowSec });
        setStep('swapping');
        const buyHash = await walletClient.writeContract({
          account: address,
          chain: arcChain,
          address: router,
          abi: ARCSIGNAL_ROUTER_V2_1_ABI,
          functionName: 'buyWithAuthorization',
          args: [...args, {
            validAfter: typed.message.validAfter, validBefore: typed.message.validBefore, nonce,
            v: Number(v ?? 27n + BigInt(yParity ?? 0)), r, s: sigS,
          }],
        });
        // From here the trade can go through whatever happens to this window, so it must never read as "nothing happened".
        afterTrade.sent(buyHash);
        const buyReceipt = await publicClient.waitForTransactionReceipt({ hash: buyHash }).catch(() => {
          throw new PlainError('Your trade was sent, but Arc has not confirmed it here yet. Check your Portfolio before you try again, so you do not pay twice.');
        });
        if (buyReceipt.status !== 'success') throw new PlainError('The trade failed on Arc, so nothing was bought. Try again.');
        setTxHash(buyHash);
        confirmedHash = buyHash;
      } else if (bytecode && bytecode !== '0x' && mAddr && aAddr) {
        const usdcAllowance = await publicClient.readContract({
          address: USDC_ADDRESS,
          abi: USDC_ABI,
          functionName: 'allowance',
          args: [address, mAddr],
        });
        if (usdcAllowance < amountRaw) {
          setStep('approving-usdc');
          const approveHash = await walletClient.writeContract({
            account: address,
            chain: arcChain,
            address: USDC_ADDRESS,
            abi: USDC_ABI,
            functionName: 'approve',
            args: [mAddr, approvalAmount],
          });
          const receipt = await publicClient.waitForTransactionReceipt({ hash: approveHash });
          if (receipt.status !== 'success') throw new Error('USDC approval failed on-chain.');
        }

        setStep('minting');
        const mintHash = await walletClient.writeContract({
          account: address,
          chain: arcChain,
          address: mAddr,
          abi: ARCSIGNAL_MARKET_V2_ABI,
          functionName: 'mintPositions',
          args: [amountRaw, address],
        });
        const mintReceipt = await publicClient.waitForTransactionReceipt({ hash: mintHash });
        if (mintReceipt.status !== 'success') throw new Error('Position mint failed on-chain.');

        const unwantedToken = buysYes ? tokenAddresses.no : tokenAddresses.yes;
        const swapFunction = buysYes ? 'swapExactNoForYes' : 'swapExactYesForNo';
        const outcomeAllowance = await publicClient.readContract({
          address: unwantedToken,
          abi: OUTCOME_TOKEN_V2_ABI,
          functionName: 'allowance',
          args: [address, aAddr],
        });
        if (outcomeAllowance < amountRaw) {
          setStep('approving-outcome');
          const approveOutcomeHash = await walletClient.writeContract({
            account: address,
            chain: arcChain,
            address: unwantedToken,
            abi: OUTCOME_TOKEN_V2_ABI,
            functionName: 'approve',
            args: [aAddr, approvalAmount],
          });
          const receipt = await publicClient.waitForTransactionReceipt({ hash: approveOutcomeHash });
          if (receipt.status !== 'success') throw new Error('Outcome token approval failed on-chain.');
        }

        const liveQuote = await publicClient.readContract({
          address: aAddr,
          abi: PREDICTION_MARKET_AMM_V2_ABI,
          functionName: 'quoteExactInput',
          args: [!buysYes, amountRaw],
        });
        const liveMinOut = liveQuote * (BPS - SLIPPAGE_BPS) / BPS;
        if (liveMinOut <= 0n) throw new Error('AMM liquidity is too thin for this position.');

        setStep('swapping');
        const swapHash = await walletClient.writeContract({
          account: address,
          chain: arcChain,
          address: aAddr,
          abi: PREDICTION_MARKET_AMM_V2_ABI,
          functionName: swapFunction,
          args: [amountRaw, liveMinOut, address],
        });
        const swapReceipt = await publicClient.waitForTransactionReceipt({ hash: swapHash });
        if (swapReceipt.status !== 'success') throw new Error('AMM swap failed on-chain.');

        setTxHash(swapHash);
        confirmedHash = swapHash;
      } else {
        // Never send a placeholder transaction and call it a position.
        throw new Error('This market contract could not be found on Arc, so no position was placed.');
      }

      setStep('success');
      void afterTrade.confirmed(confirmedHash);
      showTxToast({ title: copy.toast, detail: 'It is in your Portfolio now.', hash: confirmedHash });
    } catch (err) {
      const message = friendlyError(err);
      setError(message);
      setStep('idle');
      toast.error(message);
    }
  }

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink/40 backdrop-blur-[2px] dark:bg-black/60 p-0 sm:items-center sm:p-4">
        <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="external-v2-position-title" className="max-h-[92dvh] rounded-t-2xl sm:max-h-[calc(100dvh-32px)] sm:rounded-xl w-full max-w-xl overflow-hidden border border-rule bg-panel">
          <div className="flex items-center justify-between border-b border-rule p-5">
            <div>
              <div className="font-mono text-xs font-bold uppercase tracking-[0.08em] text-ink">{ownMarket ? arcChain.name : 'External market · Arc V2 position'}</div>
              <h2 id="external-v2-position-title" className="mt-1 text-xl font-bold text-ink">Place a position</h2>
            </div>
            <button type="button" onClick={onClose} className="rounded-lg p-2 text-ink-2 hover:bg-sunken hover:text-ink" aria-label="Close position modal"><X size={20} /></button>
          </div>

          <div className="max-h-[calc(100dvh-150px)] overflow-y-auto p-5 space-y-4">
            <div className="rounded-xl border border-rule bg-sunken p-4">
              <div className="flex flex-wrap items-center gap-2 font-mono text-xs uppercase tracking-wide">
                <span className="rounded bg-sunken px-2 py-1 font-bold text-ink">{market.category}</span>
                {!ownMarket && <span className="rounded bg-info/10 px-2 py-1 font-bold text-info">{market.source}</span>}
                {!ownMarket && <span className="rounded bg-yes-subtle px-2 py-1 font-bold text-yes">Arc V2 mirrored</span>}
              </div>
              <p className="mt-3 text-sm font-semibold leading-relaxed text-ink">{market.question}</p>
              <p className="mt-2 text-xs leading-relaxed text-ink-2">
                {ownMarket
                  ? 'Each share pays 1 USDC if you are right and nothing if you are wrong. The result follows the rules on this page.'
                  : 'This position is placed on the Arc V2 mirrored market. Final payout follows the Arc V2 oracle settlement, using the committed external source as evidence.'}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {(['FOLLOW', 'FADE'] as const).map((value) => (
                <button key={value} type="button" onClick={() => { setSide(value); setError(null); }} className={`min-h-[48px] rounded-xl border px-4 text-sm font-bold transition ${side === value ? `${value === 'FOLLOW' ? 'border-yes bg-yes text-on-yes' : 'border-no bg-no text-on-cta'}` : 'border-rule bg-sunken text-ink-2 hover:text-ink'}`}>
                  Buy {sideBuysYes(value, market.aiSuggestedSide) ? 'YES' : 'NO'}
                </button>
              ))}
            </div>

            <div className={`rounded-xl border ${accent.border} ${accent.soft} p-4`}>
              <div className="flex items-center justify-between text-sm">
                <span className="text-ink-2">Buying</span>
                <strong className={accent.text}>{tokenLabel}</strong>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 font-mono text-xs">
                <div className="rounded-lg border border-rule bg-page p-3">
                  <span className="block text-ink-2 font-sans">YES reserve</span>
                  <strong className="text-ink">{reserves ? formatUsdc(reserves.yes) : '…'}</strong>
                </div>
                <div className="rounded-lg border border-rule bg-page p-3">
                  <span className="block text-ink-2 font-sans">NO reserve</span>
                  <strong className="text-ink">{reserves ? formatUsdc(reserves.no) : '…'}</strong>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <label htmlFor="external-position-amount" className="font-mono text-xs font-bold text-ink-2">Amount</label>
              <div className="flex items-center rounded-xl border border-rule bg-sunken p-3 focus-within:border-ink">
                <div className="mr-3 flex items-center gap-1.5 rounded border border-rule bg-panel px-2.5 py-1 font-mono text-xs font-bold text-ink"><DollarSign size={13} /> USDC</div>
                <input id="external-position-amount" value={amount} onChange={(event) => { setAmount(event.target.value); setError(null); }} type="number" min="0" step="0.01" placeholder="0.00" className="min-w-0 flex-1 bg-transparent font-mono text-2xl font-bold text-ink outline-none placeholder:text-ink-2/30" />
                <button type="button" onClick={() => setAmount(formatUnits(spendable(balance), 6))} className="rounded-lg border border-rule-strong bg-sunken px-3 py-2 font-mono text-xs font-bold text-ink hover:bg-sunken">MAX</button>
              </div>
              <div className="flex items-center justify-between text-xs text-ink-2">
                <span>Wallet: <strong className="text-ink">{erc20Raw === null ? '…' : formatUsdc(balance)}</strong></span>
                <span>Slippage limit: 2.5%</span>
              </div>
              {!v21 && <label className="flex items-start gap-2 text-xs text-ink-2">
                <input type="checkbox" checked={exactApproval} onChange={(e) => setExactApproval(e.target.checked)} className="mt-0.5" />
                <span>Approve this exact amount only. By default the app asks once for up to 5× this trade, so your next trades need fewer wallet confirmations.</span>
              </label>}
            </div>

            <div className="rounded-xl border border-rule bg-sunken p-4 font-mono text-xs space-y-2">
              <div className="font-sans text-xs font-bold text-ink-2">Position preview</div>
              <div className="flex justify-between gap-3"><span className="text-ink-2">Collateral used</span><strong className="text-ink">{formatUsdc(amountRaw)}</strong></div>
              <div className="flex justify-between gap-3"><span className="text-ink-2">Estimated extra {tokenLabel} from swap</span><strong className={accent.text}>{formatUsdc(quote)}</strong></div>
              <div className="flex justify-between gap-3 border-t border-rule pt-2"><span className="text-ink">Estimated final {tokenLabel} exposure</span><strong className={accent.text}>{formatUsdc(finalExposure)}</strong></div>
              {minOut > 0n && <div className="flex justify-between gap-3"><span className="text-ink-2">Minimum swap output</span><strong className="text-ink">{formatUsdc(minOut)}</strong></div>}
            </div>

            {preview && (
              <PositionPreview
                token={tokenLabel}
                ifRight={formatUsdc(preview.ifRight)}
                profitIfRight={formatUsdc(preview.profitIfRight)}
                ifWrong={formatUsdc(preview.ifWrong)}
              />
            )}

            {(validation || error) && (
              <div className="flex gap-2 rounded-xl border border-danger/30 bg-danger/10 p-3 text-sm text-danger">
                <AlertCircle size={16} className="mt-0.5 shrink-0" />
                <span>{error ?? validation}</span>
              </div>
            )}

            {needsFunding && (
              <button type="button" onClick={() => { void loadFundUSDCModal().then(() => setFundingOpen(true)); }} className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-rule-strong bg-sunken text-sm font-bold text-ink hover:bg-sunken">
                Fund USDC on Arc <ArrowRight size={14} />
              </button>
            )}

            {txHash && (
              <a href={`${arcChain.blockExplorers.default.url}/tx/${txHash}`} target="_blank" rel="noreferrer" className="flex items-center gap-2 rounded-xl border border-yes/40 bg-yes-subtle p-3 text-sm font-semibold text-yes hover:bg-yes/15">
                <CheckCircle2 size={16} /> Position confirmed · View transaction
              </a>
            )}
            {step === 'success' && (
              <Link href="/portfolio" className="flex min-h-[44px] items-center justify-center rounded-xl border border-rule-strong text-sm font-bold text-ink hover:bg-sunken">See it in your Portfolio</Link>
            )}
          </div>

          <div className="border-t border-rule bg-panel p-5">
            <button type="button" onClick={() => void placePosition()} disabled={!canSubmit} className={`flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl px-4 font-mono text-xs font-bold transition disabled:cursor-not-allowed disabled:opacity-45 ${accent.bg} ${side === 'FOLLOW' ? 'text-on-yes' : 'text-on-no'}`}>
              {step !== 'idle' && step !== 'success' ? <Loader2 size={16} className="animate-spin" /> : null}
              {step === 'signing' ? 'Sign the USDC authorization...' : step === 'approving-usdc' ? 'Approving USDC...' : step === 'minting' ? 'Minting outcome tokens...' : step === 'approving-outcome' ? 'Approving swap...' : step === 'swapping' ? 'Swapping into position...' : step === 'success' ? 'Position placed' : isWrongNetwork ? `Switch to ${arcChain.name} (${arcChain.id})` : copy.submit}
            </button>
          </div>
        </div>
      </div>

      {fundingOpen && FundUSDCModal && (
        <FundUSDCModal
          isOpen
          onClose={() => setFundingOpen(false)}
          suggestedAmount={amount}
          onFunded={async () => {
            await refetchWalletUsdc();
          }}
        />
      )}
    </>
  );
}


