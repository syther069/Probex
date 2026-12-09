'use client';

import React, { useEffect, useState } from 'react';
import { useAccount, usePublicClient, useWalletClient } from 'wagmi';
import { formatUnits, parseSignature, parseUnits, type Address, type Hash } from 'viem';
import { AlertCircle, ArrowRight, CheckCircle2, DollarSign, Loader2, X } from 'lucide-react';
import toast from 'react-hot-toast';
import type { ArcSignalLiveMarket } from '@/lib/markets/liveMarketTypes';
import { arcChain } from '@/lib/contracts';
import { USDC_ABI, USDC_ADDRESS } from '@/lib/usdc';
import { ARCSIGNAL_MARKET_V2_ABI, OUTCOME_TOKEN_V2_ABI, PREDICTION_MARKET_AMM_V2_ABI } from '@/lib/contracts-v2';
import { quoteV2ExactInput } from '@/lib/v2-market-math';
import { positionPreview, sideBuysYes } from '@/lib/market-insight';
import { SLIPPAGE_BPS, formatUsdc, friendlyError, parseUsdc } from '@/lib/v2-trade-ui';
import { useWallet } from '@/hooks/useWallet';
import { useArcUsdcBalance } from '@/hooks/useArcUsdcBalance';
import { useFundUSDCModalLoader } from '@/hooks/useFundUSDCModalLoader';
import { useTradingDialog } from '@/components/layout/TradingDesign';
import { ARCSIGNAL_MARKET_V2_1_ABI, ARCSIGNAL_ROUTER_V2_1_ABI, ARCSIGNAL_V2_1_ROUTER_ADDRESS } from '@/lib/contracts-v2_1';
import { nowSeconds, randomNonce, receiveAuthorizationTypedData, routerBuyArgs } from '@/lib/v2_1-trade';
import { approvalAmount as approvalAmountFor } from '@/lib/approval-plan';
import { positionCopy, PositionPreview } from './PositionPreview';
import type { Token } from '@/lib/market-display';

type PositionSide = 'FOLLOW' | 'FADE';
type Step = 'idle' | 'approving-usdc' | 'minting' | 'approving-outcome' | 'signing' | 'swapping' | 'success';

const BPS = 10_000n;
const MIN_POSITION = parseUnits('1', 6);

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
  const dialogRef = useTradingDialog(true);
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
  const hasLiquidity = Boolean(reserves && reserves.yes > 0n && reserves.no > 0n);
  const needsFunding = amountRaw > 0n && erc20Raw !== null && amountRaw > balance;
  const overCap = amountCap !== undefined && amountRaw > parseUnits(String(amountCap), 6);
  const validation = invalidAmount
    ? 'Enter a valid USDC amount with up to 6 decimals.'
    : overCap
      ? `This is above your ${amountCap} USDC quick-bet limit. Lower the amount, or open the regular trade box to bet more.`
    : amountRaw > 0n && amountRaw < MIN_POSITION
      ? 'Minimum position is 1.00 USDC.'
      : needsFunding
        ? 'Insufficient ERC-20 USDC balance.'
        : !hasLiquidity
          ? 'Calculating live market pricing...'
          : null;
  const v21Blocked = v21 !== null && (!v21.tradingOpen || !ARCSIGNAL_V2_1_ROUTER_ADDRESS);
  const canSubmit = Boolean(walletClient && address && publicClient && tokenAddresses && amountRaw >= MIN_POSITION && !validation && !isWrongNetwork && step === 'idle' && !v21Blocked);

  const accent = side === 'FOLLOW'
    ? { text: 'text-[#4FDBC8]', bg: 'bg-[#4FDBC8]', soft: 'bg-[#4FDBC8]/10', border: 'border-[#4FDBC8]/35' }
    : { text: 'text-[#F3A6C8]', bg: 'bg-[#F3A6C8]', soft: 'bg-[#F3A6C8]/10', border: 'border-[#F3A6C8]/35' };

  async function placePosition() {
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
        const buyReceipt = await publicClient.waitForTransactionReceipt({ hash: buyHash });
        if (buyReceipt.status !== 'success') throw new Error('Router buy failed on-chain.');
        setTxHash(buyHash);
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
      } else {
        // Never send a placeholder transaction and call it a position.
        throw new Error('This market contract could not be found on Arc, so no position was placed.');
      }

      setStep('success');
      await refetchWalletUsdc();
      toast.success(copy.toast);
    } catch (err) {
      const message = friendlyError(err);
      setError(message);
      setStep('idle');
      toast.error(message);
    }
  }

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
        <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="external-v2-position-title" className="max-h-[calc(100dvh-24px)] w-full max-w-xl overflow-hidden rounded-2xl border border-[#403947] bg-[#1C1B1B] shadow-2xl">
          <div className="flex items-center justify-between border-b border-[#403947]/70 p-5">
            <div>
              <div className="font-mono text-[11px] font-bold uppercase tracking-[0.08em] text-[#DDB7FF]">External market · Arc V2 position</div>
              <h2 id="external-v2-position-title" className="mt-1 font-display text-xl font-bold text-[#F1EEF4]">Place a position</h2>
            </div>
            <button type="button" onClick={onClose} className="rounded-lg p-2 text-[#B0ABB5] hover:bg-white/5 hover:text-white" aria-label="Close position modal"><X size={20} /></button>
          </div>

          <div className="max-h-[calc(100dvh-150px)] overflow-y-auto p-5 space-y-4">
            <div className="rounded-xl border border-[#403947] bg-[#252229] p-4">
              <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-wide">
                <span className="rounded bg-[#DDB7FF]/10 px-2 py-1 font-bold text-[#DDB7FF]">{market.category}</span>
                <span className="rounded bg-[#C0C1FF]/10 px-2 py-1 font-bold text-[#C0C1FF]">{market.source}</span>
                <span className="rounded bg-[#4FDBC8]/10 px-2 py-1 font-bold text-[#4FDBC8]">Arc V2 mirrored</span>
              </div>
              <p className="mt-3 text-sm font-semibold leading-relaxed text-[#F1EEF4]">{market.question}</p>
              <p className="mt-2 text-xs leading-relaxed text-[#B0ABB5]">This position is placed on the Arc V2 mirrored market. Final payout follows the Arc V2 oracle settlement, using the committed external source as evidence.</p>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {(['FOLLOW', 'FADE'] as const).map((value) => (
                <button key={value} type="button" onClick={() => { setSide(value); setError(null); }} className={`min-h-[48px] rounded-xl border px-4 text-sm font-bold transition ${side === value ? `${value === 'FOLLOW' ? 'border-[#4FDBC8] bg-[#4FDBC8] text-[#131313]' : 'border-[#F3A6C8] bg-[#F3A6C8] text-[#240B35]'}` : 'border-[#403947] bg-[#252229] text-[#B0ABB5] hover:text-white'}`}>
                  Buy {sideBuysYes(value, market.aiSuggestedSide) ? 'YES' : 'NO'}
                </button>
              ))}
            </div>

            <div className={`rounded-xl border ${accent.border} ${accent.soft} p-4`}>
              <div className="flex items-center justify-between text-sm">
                <span className="text-[#B0ABB5]">Buying</span>
                <strong className={accent.text}>{tokenLabel}</strong>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 font-mono text-xs">
                <div className="rounded-lg border border-[#403947] bg-[#131313] p-3">
                  <span className="block text-[#B0ABB5] font-sans">YES reserve</span>
                  <strong className="text-[#F1EEF4]">{reserves ? formatUsdc(reserves.yes) : '…'}</strong>
                </div>
                <div className="rounded-lg border border-[#403947] bg-[#131313] p-3">
                  <span className="block text-[#B0ABB5] font-sans">NO reserve</span>
                  <strong className="text-[#F1EEF4]">{reserves ? formatUsdc(reserves.no) : '…'}</strong>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <label htmlFor="external-position-amount" className="font-mono text-xs font-bold uppercase tracking-wider text-[#B0ABB5]">Amount</label>
              <div className="flex items-center rounded-xl border border-[#403947] bg-[#252229] p-3 focus-within:border-[#DDB7FF]">
                <div className="mr-3 flex items-center gap-1.5 rounded border border-[#403947] bg-[#1C1B1B] px-2.5 py-1 font-mono text-xs font-bold text-[#DDB7FF]"><DollarSign size={13} /> USDC</div>
                <input id="external-position-amount" value={amount} onChange={(event) => { setAmount(event.target.value); setError(null); }} type="number" min="0" step="0.01" placeholder="0.00" className="min-w-0 flex-1 bg-transparent font-mono text-2xl font-bold text-[#F1EEF4] outline-none placeholder:text-[#B0ABB5]/30" />
                <button type="button" onClick={() => setAmount(formatUnits(balance, 6))} className="rounded-lg border border-[#DDB7FF]/30 bg-[#DDB7FF]/10 px-3 py-2 font-mono text-xs font-bold text-[#DDB7FF] hover:bg-[#DDB7FF]/20">MAX</button>
              </div>
              <div className="flex items-center justify-between text-xs text-[#B0ABB5]">
                <span>Wallet: <strong className="text-[#F1EEF4]">{erc20Raw === null ? '…' : formatUsdc(balance)}</strong></span>
                <span>Slippage limit: 2.5%</span>
              </div>
              <label className="flex items-start gap-2 text-xs text-[#B0ABB5]">
                <input type="checkbox" checked={exactApproval} onChange={(e) => setExactApproval(e.target.checked)} className="mt-0.5" />
                <span>Approve this exact amount only. By default the app asks once for up to 5× this trade, so your next trades need fewer wallet confirmations.</span>
              </label>
            </div>

            <div className="rounded-xl border border-[#403947] bg-[#252229] p-4 font-mono text-xs space-y-2">
              <div className="font-sans text-xs font-bold uppercase tracking-wider text-[#B0ABB5]">Position preview</div>
              <div className="flex justify-between gap-3"><span className="text-[#B0ABB5]">Collateral used</span><strong className="text-[#F1EEF4]">{formatUsdc(amountRaw)}</strong></div>
              <div className="flex justify-between gap-3"><span className="text-[#B0ABB5]">Estimated extra {tokenLabel} from swap</span><strong className={accent.text}>{formatUsdc(quote)}</strong></div>
              <div className="flex justify-between gap-3 border-t border-[#403947]/70 pt-2"><span className="text-[#F1EEF4]">Estimated final {tokenLabel} exposure</span><strong className={accent.text}>{formatUsdc(finalExposure)}</strong></div>
              {minOut > 0n && <div className="flex justify-between gap-3"><span className="text-[#B0ABB5]">Minimum swap output</span><strong className="text-[#F1EEF4]">{formatUsdc(minOut)}</strong></div>}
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
              <div className="flex gap-2 rounded-xl border border-[#FFB4AB]/30 bg-[#FFB4AB]/10 p-3 text-sm text-[#FFB4AB]">
                <AlertCircle size={16} className="mt-0.5 shrink-0" />
                <span>{error ?? validation}</span>
              </div>
            )}

            {needsFunding && (
              <button type="button" onClick={() => { void loadFundUSDCModal().then(() => setFundingOpen(true)); }} className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-[#DDB7FF]/30 bg-[#DDB7FF]/10 text-sm font-bold text-[#DDB7FF] hover:bg-[#DDB7FF]/20">
                Fund USDC on Arc <ArrowRight size={14} />
              </button>
            )}

            {txHash && (
              <a href={`${arcChain.blockExplorers.default.url}/tx/${txHash}`} target="_blank" rel="noreferrer" className="flex items-center gap-2 rounded-xl border border-[#4FDBC8]/30 bg-[#4FDBC8]/10 p-3 text-sm font-semibold text-[#4FDBC8] hover:bg-[#4FDBC8]/15">
                <CheckCircle2 size={16} /> Position confirmed · View transaction
              </a>
            )}
          </div>

          <div className="border-t border-[#403947]/70 bg-[#1C1B1B] p-5">
            <button type="button" onClick={() => void placePosition()} disabled={!canSubmit} className={`flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl px-4 font-mono text-xs font-bold uppercase tracking-wider transition disabled:cursor-not-allowed disabled:opacity-45 ${accent.bg} text-[#131313]`}>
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


