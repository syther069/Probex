'use client';

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  ArrowDown,
  ArrowRight,
  Check,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useAccount } from 'wagmi';
import type { EIP1193Provider } from 'viem';
import { formatCircleGasFee } from '@/lib/circle-fees';
import {
  clearCircleBridgeRecovery,
  loadCircleBridgeRecovery,
  saveCircleBridgeRecovery,
} from '@/lib/circle-bridge-recovery';
import {
  bridgeUsdcToArc,
  canRetryCircleBridge,
  createBrowserWalletViemAdapter,
  estimateBridgeUsdc,
  retryBridgeUsdc,
  supportedFundingSourceChains,
  type BrowserWalletViemAdapter,
  type CircleBridgeResult,
  type CircleBridgeProgress,
  type FundingSourceChain,
  isCircleBridgeToArcEnabled,
} from '@/lib/circle-app-kit';
import { arcChain } from '@/lib/contracts';

type FlowState =
  | 'idle'
  | 'estimating'
  | 'ready'
  | 'preparing'
  | 'signature'
  | 'bridging'
  | 'confirming'
  | 'complete'
  | 'error';

type FeeSummary = {
  protocol: string;
  forwarder: string;
  kit: string;
  gas: string;
};

const subscribeToClient = () => () => {};
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

export interface FundUSDCModalProps {
  isOpen: boolean;
  onClose: () => void;
  onFunded?: () => void | Promise<void>;
  suggestedAmount?: string;
  /** Arc address that receives the USDC; defaults to the connected wallet. */
  recipient?: string;
}

function friendlyCircleError(error: unknown) {
  const raw = error instanceof Error ? error.message : String(error);
  const message = raw.toLowerCase();
  if (message.includes('user rejected') || message.includes('user denied')) {
    return 'You cancelled the wallet request. No funds were moved.';
  }
  if (message.includes('insufficient')) {
    return 'The source wallet needs enough USDC and source-chain gas to complete this bridge.';
  }
  if (message.includes('chain') || message.includes('network')) {
    return 'Your wallet could not switch to the required network. Add the source network and retry.';
  }
  return raw.split(/(?:Details:|Docs:|Version:)/i)[0].trim().slice(0, 180) ||
    'Circle Bridge Kit could not complete the bridge. Please retry.';
}

function flowFromProgress(progress: CircleBridgeProgress): FlowState {
  const name = progress.name.toLowerCase();
  if (progress.state === 'error') return 'error';
  if (
    name.includes('attestation') ||
    name.includes('forward') ||
    name.includes('mint')
  ) return 'confirming';
  if (name.includes('burn')) return 'bridging';
  if (name.includes('approve')) return 'signature';
  return 'preparing';
}

function summarizeEstimate(estimate: Awaited<ReturnType<typeof estimateBridgeUsdc>>): FeeSummary {
  const summarize = (type: 'provider' | 'forwarder' | 'kit', empty: string) => estimate.fees
    .filter((fee) => fee.type === type && fee.amount != null && Number(fee.amount) > 0)
    .map((fee) => `${fee.amount} ${fee.token}`)
    .join(' + ') || empty;
  const protocol = summarize('provider', 'No CCTP protocol fee quoted');
  const forwarder = summarize('forwarder', 'No forwarding fee quoted');
  const kit = summarize('kit', 'No application fee');
  const gas = estimate.gasFees
    .map((fee) => {
      if (!fee.fees) return `${fee.name}: unavailable`;
      const nativeFee = formatCircleGasFee(fee.fees.fee);
      return nativeFee
        ? `${fee.name}: ~${nativeFee} ${fee.token}`
        : `${fee.name}: unavailable`;
    })
    .join(' · ') || 'Wallet will quote the network fee';
  return { protocol, forwarder, kit, gas };
}

export default function FundUSDCModal({
  isOpen,
  onClose,
  onFunded,
  suggestedAmount = '',
  recipient,
}: FundUSDCModalProps) {
  const { address, connector, isConnected } = useAccount();
  const [sourceChain, setSourceChain] = useState<FundingSourceChain>(
    () => supportedFundingSourceChains[0]?.id ?? 'Ethereum',
  );
  const [amount, setAmount] = useState(suggestedAmount);
  const [flow, setFlow] = useState<FlowState>('idle');
  const [fees, setFees] = useState<FeeSummary | null>(null);
  const [steps, setSteps] = useState<CircleBridgeProgress[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [adapter, setAdapter] = useState<BrowserWalletViemAdapter | null>(null);
  const [failedResult, setFailedResult] = useState<CircleBridgeResult | null>(null);
  const canUseDOM = useSyncExternalStore(
    subscribeToClient,
    getClientSnapshot,
    getServerSnapshot,
  );

  const numericAmount = Number(amount);
  const validAmount = Number.isFinite(numericAmount) && numericAmount > 0;
  const isBusy = ['estimating', 'preparing', 'signature', 'bridging', 'confirming'].includes(flow);
  const source = useMemo(
    () => supportedFundingSourceChains.find((chain) => chain.id === sourceChain),
    [sourceChain],
  );

  useEffect(() => {
    if (!supportedFundingSourceChains.some((chain) => chain.id === sourceChain)) {
      setSourceChain(supportedFundingSourceChains[0]?.id ?? 'Ethereum');
    }
  }, [sourceChain]);

  useEffect(() => {
    if (!isOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [isOpen]);

  const getAdapter = async () => {
    if (!connector) throw new Error('Connect a browser wallet first.');
    const provider = await connector.getProvider();
    if (!provider) throw new Error('The connected wallet did not expose a signing provider.');
    const next = await createBrowserWalletViemAdapter(provider as EIP1193Provider);
    setAdapter(next);
    return next;
  };

  const updateProgress = (progress: CircleBridgeProgress) => {
    setFlow(flowFromProgress(progress));
    setSteps((current) => {
      const index = current.findIndex((step) => step.name === progress.name);
      if (index === -1) return [...current, progress];
      return current.map((step, stepIndex) => stepIndex === index ? progress : step);
    });
  };

  const handleEstimate = async () => {
    if (!validAmount) return;
    if (!isCircleBridgeToArcEnabled) {
      setError('Circle Bridge Kit does not support Arc mainnet in this app version.');
      setFlow('error');
      return;
    }
    try {
      setError(null);
      setFlow('estimating');
      const walletAdapter = adapter ?? await getAdapter();
      const estimate = await estimateBridgeUsdc({
        adapter: walletAdapter,
        sourceChain,
        amount,
        recipientAddress: recipient,
      });
      setFees(summarizeEstimate(estimate));
      setFlow('ready');
    } catch (estimateError) {
      setError(friendlyCircleError(estimateError));
      setFlow('error');
    }
  };

  const handleBridge = async () => {
    if (!validAmount) return;
    if (!isCircleBridgeToArcEnabled) {
      setError('Circle Bridge Kit does not support Arc mainnet in this app version.');
      setFlow('error');
      return;
    }
    try {
      setError(null);
      setSteps([]);
      setFailedResult(null);
      setFlow('preparing');
      const walletAdapter = adapter ?? await getAdapter();
      const result = await bridgeUsdcToArc(
        { adapter: walletAdapter, sourceChain, amount, recipientAddress: recipient },
        updateProgress,
      );
      setSteps(result.steps);
      if (result.state !== 'success') {
        const failed = result.steps.find((step) => step.state === 'error');
        setFailedResult(canRetryCircleBridge(result) ? result : null);
        if (address && canRetryCircleBridge(result)) saveCircleBridgeRecovery(address, result);
        setError(friendlyCircleError(failed?.errorMessage ?? 'The bridge did not complete.'));
        setFlow('error');
        return;
      }
      clearCircleBridgeRecovery();
      setFlow('complete');
      await onFunded?.();
    } catch (bridgeError) {
      setError(friendlyCircleError(bridgeError));
      setFlow('error');
    }
  };

  const handleRetryBridge = async () => {
    if (!failedResult || !adapter) return;
    try {
      setError(null);
      setFlow('preparing');
      const result = await retryBridgeUsdc(failedResult, adapter, updateProgress);
      setSteps(result.steps);
      if (result.state !== 'success') {
        const failed = result.steps.find((step) => step.state === 'error');
        setFailedResult(canRetryCircleBridge(result) ? result : null);
        if (address && canRetryCircleBridge(result)) saveCircleBridgeRecovery(address, result);
        setError(friendlyCircleError(failed?.errorMessage ?? 'The bridge retry did not complete.'));
        setFlow('error');
        return;
      }
      clearCircleBridgeRecovery();
      setFailedResult(null);
      setFlow('complete');
      await onFunded?.();
    } catch (retryError) {
      setError(friendlyCircleError(retryError));
      setFlow('error');
    }
  };

  const resetReview = useCallback(() => {
    setFlow('idle');
    setFees(null);
    setSteps([]);
    setError(null);
    setFailedResult(null);
  }, []);

  useEffect(() => {
    setAdapter(null);
    resetReview();
    if (!isOpen || !address) return;
    const recoverable = loadCircleBridgeRecovery(address);
    if (!recoverable) return;
    setAmount(recoverable.amount);
    setSteps(recoverable.steps);
    setFailedResult(recoverable);
    setError('A previous Circle transfer needs recovery. Reconnect the same wallet and retry the remaining step.');
    setFlow('error');
  }, [address, connector?.id, isOpen, resetReview]);

  const handleClose = useCallback(() => {
    resetReview();
    onClose();
  }, [onClose, resetReview]);

  useEffect(() => {
    if (!isOpen || isBusy) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') handleClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleClose, isBusy, isOpen]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    event.stopPropagation();

    if (isBusy || flow === 'complete') return;
    if (flow === 'ready') {
      void handleBridge();
      return;
    }
    if (flow === 'error' && failedResult) {
      void handleRetryBridge();
      return;
    }
    void handleEstimate();
  };

  const timeline = [
    { key: 'preparing', label: 'Preparing route' },
    { key: 'signature', label: 'Wallet signatures' },
    { key: 'bridging', label: 'Burning source USDC' },
    { key: 'confirming', label: 'Circle forwarding to Arc' },
    { key: 'complete', label: 'Funds available' },
  ] as const;

  if (!isOpen || !canUseDOM) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-ink/40 p-4 backdrop-blur-[2px] dark:bg-black/60"
      onMouseDown={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget && !isBusy) handleClose();
      }}
      onClick={(event) => event.stopPropagation()}
    >
      <form
        onSubmit={handleSubmit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="fund-usdc-title"
        aria-describedby="fund-usdc-description"
        aria-busy={isBusy}
        className="relative flex max-h-[92vh] w-full max-w-[34rem] flex-col overflow-hidden rounded-2xl border border-mark/20 bg-page shadow-card"
      >
        <div className="flex items-start justify-between border-b border-rule p-5">
          <div>
            <div className="flex items-center gap-2.5">
              <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-mark">Arc settlement route</p>
              <span className="rounded-full border border-rule bg-sunken px-2 py-0.5 font-mono text-[9px] uppercase tracking-[0.14em] text-ink-3">{arcChain.testnet ? 'Testnet' : 'Mainnet'}</span>
            </div>
            <h2 id="fund-usdc-title" className="mt-2 text-xl font-semibold tracking-[-0.02em] text-ink">Fund your Arc wallet</h2>
            <p id="fund-usdc-description" className="mt-1 text-sm text-ink-3">Move USDC to Arc through Circle&apos;s native infrastructure.</p>
          </div>
          <button type="button" aria-label="Close funding modal" disabled={isBusy} onClick={handleClose} className="rounded-full border border-transparent p-2 text-ink-3 transition hover:border-rule hover:bg-sunken hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta/70 disabled:opacity-40">
            <X size={18} />
          </button>
        </div>

        <div className="overflow-y-auto p-5">
          {!isCircleBridgeToArcEnabled ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-success/30 bg-success/10 p-4 text-sm text-ink space-y-2">
                <div className="flex items-center gap-2 text-success font-bold">
                  <ShieldCheck size={18} />
                  <span>Arc Mainnet Bridge & Onramp</span>
                </div>
                <p className="text-xs text-ink-2 leading-relaxed">
                  Arc Mainnet is live with native Circle CCTP bridging and direct Apple Pay / Card onramping via Arc Portal.
                </p>
              </div>

              <a
                href="https://portal.arc.io"
                target="_blank"
                rel="noopener noreferrer"
                className="w-full flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-cta text-on-cta font-bold text-xs uppercase tracking-wider font-mono hover:bg-cta/90 transition-all shadow-lg"
              >
                <span>Open Arc Portal (Bridge & Onramp)</span>
                <ExternalLink size={14} />
              </a>

              <a
                href="https://faucet.circle.com"
                target="_blank"
                rel="noopener noreferrer"
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl border border-rule bg-sunken text-ink-2 hover:text-ink text-xs font-mono transition-all"
              >
                <span>Circle Developer Faucet</span>
                <ExternalLink size={12} />
              </a>
            </div>
          ) : !isConnected || !address ? (
            <div className="rounded-xl border border-warning/20 bg-warning/10 p-4 text-sm text-amber-200">
              Connect a wallet before choosing a funding route.
            </div>
          ) : (
            <>
              <label htmlFor="circle-source-chain" className="mb-2 block font-mono text-[10px] uppercase tracking-wider text-ink-3">From</label>
              <select id="circle-source-chain" autoFocus value={sourceChain} disabled={isBusy || flow === 'complete'} onChange={(event) => { setSourceChain(event.target.value as FundingSourceChain); resetReview(); }} className="w-full rounded-xl border border-rule bg-sunken px-4 py-3 text-sm text-ink outline-none transition focus:border-mark/60 focus:ring-2 focus:ring-cta/10">
                {supportedFundingSourceChains.map((chain) => <option key={chain.id} value={chain.id}>{chain.name}</option>)}
              </select>

              <div className="flex justify-center py-3 text-mark"><ArrowDown size={18} /></div>

              <div className="rounded-xl border border-mark/20 bg-sunken p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="font-mono text-[10px] uppercase tracking-wider text-ink-3">To</p>
                    <p className="mt-1 font-semibold text-ink">{arcChain.name}</p>
                  </div>
                  <span className="rounded-full border border-success/20 bg-success/10 px-2 py-1 font-mono text-[10px] text-success">{arcChain.id}</span>
                </div>
                <p className="mt-3 truncate font-mono text-xs text-ink-3">{recipient ?? address}</p>
              </div>

              <label htmlFor="circle-bridge-amount" className="mb-2 mt-5 block font-mono text-[10px] uppercase tracking-wider text-ink-3">Amount</label>
              <div className="flex items-center rounded-xl border border-rule bg-sunken px-4 transition focus-within:border-mark/60 focus-within:ring-2 focus-within:ring-cta/10">
                <input id="circle-bridge-amount" inputMode="decimal" value={amount} disabled={isBusy || flow === 'complete'} onChange={(event) => { setAmount(event.target.value); resetReview(); }} placeholder="0.00" className="min-w-0 flex-1 bg-transparent py-3 text-lg font-semibold text-ink outline-none" />
                <span className="font-mono text-xs font-bold text-mark">USDC</span>
              </div>
              <p className="mt-2 text-xs text-ink-3">Your wallet signs approval and burning on {source?.name}. Circle forwards the mint to Arc, so you do not need an existing Arc gas balance.</p>

              {fees && (
                <div className="mt-4 rounded-xl border border-rule bg-sunken p-4 text-xs">
                  <div className="flex justify-between gap-4"><span className="text-ink-3">Protocol fee</span><span className="text-right text-ink">{fees.protocol}</span></div>
                  <div className="mt-2 flex justify-between gap-4"><span className="text-ink-3">Circle forwarding fee</span><span className="text-right text-ink">{fees.forwarder}</span></div>
                  <div className="mt-2 flex justify-between gap-4"><span className="text-ink-3">Application fee</span><span className="text-right text-ink">{fees.kit}</span></div>
                  <div className="mt-2 flex justify-between gap-4"><span className="text-ink-3">Network fee</span><span className="text-right text-ink">{fees.gas}</span></div>
                  <p className="mt-2 text-[10px] text-ink-3">Arc destination fees are paid in native USDC.</p>
                </div>
              )}

              {(isBusy || flow === 'complete' || steps.length > 0) && (
                <div aria-live="polite" className="mt-5 space-y-3 rounded-xl border border-rule bg-black/20 p-4">
                  {timeline.map((item, index) => {
                    const currentOrder = timeline.findIndex((entry) => entry.key === flow);
                    const done = flow === 'complete' || index < currentOrder;
                    const active = item.key === flow;
                    return (
                      <div key={item.key} className="flex items-center gap-3 text-sm">
                        <span className={`flex h-6 w-6 items-center justify-center rounded-full border ${done ? 'border-success/40 bg-success/10 text-success' : active ? 'border-mark/50 bg-cta/10 text-mark' : 'border-rule text-ink-3'}`}>
                          {done ? <Check size={13} /> : active ? <Loader2 size={13} className="animate-spin" /> : index + 1}
                        </span>
                        <span className={done || active ? 'text-ink' : 'text-ink-3'}>{item.label}</span>
                      </div>
                    );
                  })}
                </div>
              )}

              {steps.some((step) => step.explorerUrl) && (
                <div className="mt-4 flex flex-wrap gap-2">
                  {steps.filter((step) => step.explorerUrl).map((step) => (
                    <a key={`${step.name}-${step.txHash}`} href={step.explorerUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-full border border-rule px-3 py-1.5 text-xs text-mark hover:bg-sunken">
                      {step.name} <ExternalLink size={11} />
                    </a>
                  ))}
                </div>
              )}

              {error && (
                <div role="alert" className="mt-4 flex gap-3 rounded-xl border border-mark/25 bg-cta/[0.07] p-4 text-sm text-ink">
                  <AlertCircle size={17} className="mt-0.5 shrink-0" /><span>{error}</span>
                </div>
              )}
            </>
          )}
        </div>

        <div className="border-t border-rule p-5">
          {flow === 'complete' ? (
            <button type="button" onClick={handleClose} className="w-full rounded-xl bg-cta py-3.5 text-sm font-bold text-on-cta transition hover:bg-cta/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta focus-visible:ring-offset-2 focus-visible:ring-offset-page">Done</button>
          ) : flow === 'ready' ? (
            <button type="submit" className="flex w-full items-center justify-center gap-2 rounded-xl bg-cta py-3.5 text-sm font-bold text-on-cta transition hover:bg-cta/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta focus-visible:ring-offset-2 focus-visible:ring-offset-page">Bridge {amount} USDC to Arc <ArrowRight size={15} /></button>
          ) : flow === 'error' ? (
            <button type="submit" disabled={!validAmount || !isConnected} className="flex w-full items-center justify-center gap-2 rounded-xl bg-cta py-3.5 text-sm font-bold text-on-cta transition hover:bg-cta/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta focus-visible:ring-offset-2 focus-visible:ring-offset-page disabled:cursor-not-allowed disabled:opacity-40"><RefreshCw size={15} /> {failedResult ? 'Retry bridge' : 'Retry estimate'}</button>
          ) : (
            <button type="submit" disabled={!validAmount || !isConnected || isBusy} className="flex w-full items-center justify-center gap-2 rounded-xl bg-cta py-3.5 text-sm font-bold text-on-cta transition hover:bg-cta/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta focus-visible:ring-offset-2 focus-visible:ring-offset-page disabled:cursor-not-allowed disabled:opacity-40">
              {flow === 'estimating' ? <><Loader2 size={15} className="animate-spin" /> Estimating route...</> : 'Review bridge'}
            </button>
          )}
          <div className="mt-3 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-[11px] text-ink-3">
            <span className="inline-flex items-center gap-1.5"><ShieldCheck size={12} /> Circle CCTP settlement</span>
            {arcChain.testnet ? (
              <a href="https://faucet.circle.com/" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 transition hover:text-mark">Get testnet USDC <ExternalLink size={11} /></a>
            ) : (
              <span>Real USDC on Arc Mainnet via Circle CCTP v2.</span>
            )}
          </div>
        </div>
      </form>
    </div>,
    document.body,
  );
}
