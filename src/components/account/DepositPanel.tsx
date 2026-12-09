'use client';

import { useState } from 'react';
import { encodeFunctionData, erc20Abi, parseUnits } from 'viem';
import { useConnection, useSendTransaction } from 'wagmi';
import { Check, Copy, ExternalLink, Loader2 } from 'lucide-react';
import { arcChain, publicClient } from '@/lib/contracts';
import { activeArcNetworkId } from '@/lib/arc-network';
import { ARC_USDC_ADDRESS } from '@/lib/v2_1-trade';
import { useProbexAccount } from '@/lib/account/useProbexAccount';
import PanelShell, { panelButton, panelInput, panelLabel } from './PanelShell';

const FAUCET_URL = 'https://faucet.circle.com';

export default function DepositPanel({ isOpen, onClose }: Readonly<{ isOpen: boolean; onClose: () => void }>) {
  return (
    <PanelShell isOpen={isOpen} onClose={onClose} title="Deposit USDC">
      <DepositBody />
    </PanelShell>
  );
}

function DepositBody() {
  const { account, address, refreshBalance } = useProbexAccount();
  const wallet = useConnection();
  const { sendTransactionAsync } = useSendTransaction();
  const [copied, setCopied] = useState(false);
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  if (!address || !account) return null;

  const walletReady = account.owner === 'wallet' && wallet.status === 'connected' && wallet.address?.toLowerCase() === account.ownerAddress?.toLowerCase();
  const wrongNetwork = walletReady && wallet.chainId !== arcChain.id;

  const copy = () => {
    void navigator.clipboard.writeText(address).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); });
  };

  const depositFromWallet = async () => {
    let value = 0n;
    try { value = parseUnits(amount.trim() || '0', 6); } catch { value = 0n; }
    if (value <= 0n) { setNote({ ok: false, text: 'Enter an amount' }); return; }
    setBusy(true);
    setNote(null);
    try {
      const hash = await sendTransactionAsync({
        chainId: arcChain.id,
        to: ARC_USDC_ADDRESS,
        data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [address, value] }),
      });
      await publicClient.waitForTransactionReceipt({ hash });
      await refreshBalance();
      setAmount('');
      setNote({ ok: true, text: 'Deposited. Your balance has been updated.' });
    } catch (e) {
      const raw = e instanceof Error ? e.message : '';
      setNote({ ok: false, text: /reject|denied|cancel/i.test(raw) ? 'Cancelled. No funds were moved.' : 'The deposit did not go through. Check your wallet balance and try again.' });
    } finally {
      setBusy(false);
    }
  };

  const testnet = activeArcNetworkId === 'testnet';
  return (
    <div>
      <p className="text-sm text-ink-2">
        Send USDC on {arcChain.name} to your Probex account address.{testnet ? ' Use test USDC only.' : ''} Do not send anything from another network.
      </p>
      <p className="mt-3 flex items-center gap-2 text-[13px] text-ink-3">
        <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${testnet ? 'bg-warning' : 'bg-success'}`} />
        Network: {arcChain.name}
      </p>

      <span className={panelLabel}>Your account address</span>
      <button type="button" onClick={copy} aria-label={copied ? 'Address copied' : 'Copy address'} className="flex w-full items-center justify-between gap-3 rounded-lg border border-rule-strong bg-sunken px-3 py-3 text-left hover:border-ink-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta">
        <span className="break-all font-mono text-xs">{address}</span>
        {copied ? <Check size={15} className="shrink-0 text-success" /> : <Copy size={15} className="shrink-0 text-ink-2" />}
      </button>

      {testnet && (
        <a href={FAUCET_URL} target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex items-center gap-1.5 text-sm text-ink-2 underline-offset-4 hover:text-ink hover:underline">
          Get test USDC from the Circle faucet <ExternalLink aria-hidden className="h-3.5 w-3.5" />
        </a>
      )}

      {account.owner === 'wallet' && (
        <div className="mt-2">
          <label htmlFor="deposit-amount" className={panelLabel}>Deposit from your wallet</label>
          {walletReady ? (
            <>
              <input id="deposit-amount" inputMode="decimal" value={amount} disabled={busy} onChange={(e) => setAmount(e.target.value)} placeholder="0.00 USDC" className={panelInput} />
              <button type="button" disabled={busy || wrongNetwork} onClick={() => void depositFromWallet()} className={`${panelButton} mt-3`}>
                {busy && <Loader2 size={16} className="animate-spin" />}
                {wrongNetwork ? `Switch your wallet to ${arcChain.name}` : 'Deposit'}
              </button>
            </>
          ) : (
            <p className="text-sm text-ink-2">Reconnect the wallet that owns this account to deposit from it.</p>
          )}
        </div>
      )}
      {note && (
        <p role="status" className={`mt-4 flex items-center gap-2 text-sm ${note.ok ? 'text-success' : 'text-danger'}`}>
          {note.ok && <Check aria-hidden className="h-4 w-4" />}{note.text}
        </p>
      )}
      <p className="mt-4 text-xs text-ink-3">Copy the address above; a QR code is not available yet.</p>
    </div>
  );
}
