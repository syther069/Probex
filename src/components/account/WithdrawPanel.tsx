'use client';

import { useState } from 'react';
import { formatUnits, type Address } from 'viem';
import { Check, ExternalLink, Loader2 } from 'lucide-react';
import { arcChain } from '@/lib/contracts';
import { withdrawCalls } from '@/lib/account/calls';
import { formatUsdc } from '@/lib/account/format';
import { useProbexAccount } from '@/lib/account/useProbexAccount';
import { maxWithdrawAmount, validateWithdraw } from '@/lib/account/withdraw';
import PanelShell, { panelButton, panelGhost, panelInput, panelLabel } from './PanelShell';
import { activeArcNetworkId } from '@/lib/arc-network';
import { usdcUnit } from '@/components/ui/format';

export default function WithdrawPanel({ isOpen, onClose }: Readonly<{ isOpen: boolean; onClose: () => void }>) {
  return (
    <PanelShell isOpen={isOpen} onClose={onClose} title="Withdraw USDC">
      <WithdrawBody onClose={onClose} />
    </PanelShell>
  );
}

type Outcome = { kind: 'success' | 'pending' | 'error' | 'cancelled'; text: string; txHash?: string };

function WithdrawBody({ onClose }: Readonly<{ onClose: () => void }>) {
  const { account, address, balance, send } = useProbexAccount();
  const [to, setTo] = useState<string>(account?.owner === 'wallet' ? account.ownerAddress ?? '' : '');
  const [amount, setAmount] = useState('');
  const [confirming, setConfirming] = useState<{ to: Address; amount: bigint } | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  if (!account || !address) return null;

  const bal = balance ?? 0n;
  const check = validateWithdraw({ to: to.trim(), amount, balance: bal, self: address });
  const showReason = !check.ok && (to.trim() !== '' || amount.trim() !== '');
  const explorer = arcChain.blockExplorers?.default.url;

  const confirm = async () => {
    if (!confirming) return;
    setBusy(true);
    try {
      const result = await send(withdrawCalls({ to: confirming.to, amount: confirming.amount }), 'Withdraw');
      if (result === 'cancelled') setOutcome({ kind: 'cancelled', text: 'Cancelled. No funds were moved.' });
      else if (result.status === 'success') setOutcome({ kind: 'success', text: 'Withdrawal sent.', txHash: result.txHash ?? undefined });
      else if (result.status === 'pending') setOutcome({ kind: 'pending', text: 'Pending. The network has not confirmed it yet; check your balance in a minute.' });
      else setOutcome({ kind: 'error', text: 'The withdrawal did not go through. No funds were moved.' });
    } catch (e) {
      setOutcome({ kind: 'error', text: (e instanceof Error ? e.message : '').split(/(?:Details:|Docs:|Version:)/i)[0].trim().slice(0, 180) || 'The withdrawal failed. Try again.' });
    } finally {
      setBusy(false);
    }
  };

  if (outcome) {
    return (
      <div className="mt-4">
        <p role="status" className={`flex items-center gap-2 text-sm ${outcome.kind === 'success' ? 'text-success' : outcome.kind === 'error' ? 'text-danger' : 'text-ink'}`}>
          {outcome.kind === 'success' && <Check aria-hidden className="h-4 w-4" />}{outcome.text}
        </p>
        {outcome.txHash && explorer && (
          <a href={`${explorer}/tx/${outcome.txHash}`} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-sm text-ink-2 underline-offset-4 hover:text-ink hover:underline">
            View on explorer <ExternalLink size={12} />
          </a>
        )}
        <div className="mt-4 space-y-2">
          {outcome.kind === 'error' || outcome.kind === 'cancelled'
            ? <button type="button" className={panelButton} onClick={() => { setOutcome(null); setConfirming(null); }}>Back</button>
            : <button type="button" className={panelButton} onClick={onClose}>Done</button>}
        </div>
      </div>
    );
  }

  if (confirming) {
    return (
      <div className="mt-4">
        <p className="text-sm text-ink-2">Check the details. A withdrawal cannot be undone.</p>
        <span className={panelLabel}>Send</span>
        <p className="font-mono text-lg font-semibold num">{formatUnits(confirming.amount, 6)} {usdcUnit(activeArcNetworkId === 'testnet')}</p>
        <span className={panelLabel}>To</span>
        <p className="break-all font-mono text-xs">{confirming.to}</p>
        <p className="mt-3 text-xs text-ink-3">A small network fee is paid from your account balance.</p>
        <div className="mt-5 space-y-2">
          <button type="button" disabled={busy} onClick={() => void confirm()} className={panelButton}>
            {busy && <Loader2 size={16} className="animate-spin" />}
            Confirm withdrawal
          </button>
          <button type="button" disabled={busy} onClick={() => setConfirming(null)} className={panelGhost}>Back</button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <p className="text-sm text-ink-2">
        Balance <span className="font-mono text-ink num">{balance === null ? '—' : `${formatUsdc(balance)} ${usdcUnit(activeArcNetworkId === 'testnet')}`}</span>. Probex keeps 0.05 USDC in your account for network fees.
      </p>
      <label htmlFor="withdraw-to" className={panelLabel}>To (Arc address)</label>
      <input id="withdraw-to" value={to} onChange={(e) => setTo(e.target.value)} placeholder="0x…" spellCheck={false} className={`${panelInput} font-mono`} />
      <label htmlFor="withdraw-amount" className={panelLabel}>Amount</label>
      <div className="flex items-center gap-2">
        <input id="withdraw-amount" inputMode="decimal" aria-invalid={showReason || undefined} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" className={`${panelInput} font-mono`} />
        <button type="button" onClick={() => setAmount(maxWithdrawAmount(bal))} className="h-11 shrink-0 rounded-lg border border-rule-strong px-3 text-sm font-medium text-ink-2 hover:bg-sunken hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta">Max</button>
      </div>
      {showReason && !check.ok && <p role="alert" className="mt-3 text-sm text-danger">{check.reason}</p>}
      <button
        type="button"
        disabled={!check.ok}
        onClick={() => { if (check.ok) setConfirming({ to: to.trim() as Address, amount: check.amount }); }}
        className={`${panelButton} mt-5`}
      >
        Review withdrawal
      </button>
    </div>
  );
}
