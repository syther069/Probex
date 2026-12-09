'use client';

import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useConnect, useConnection, type Connector } from 'wagmi';
import { Fingerprint, KeyRound, Loader2, Wallet, X } from 'lucide-react';
import { tradingDesign, useTradingDialog } from '@/components/layout/TradingDesign';
import { useProbexAccount } from '@/lib/account/useProbexAccount';

const option = 'flex w-full items-center gap-3 rounded-xl border border-white/10 bg-[#1b1b1e] px-4 py-3 text-left text-sm font-semibold text-[#f1eef4] transition hover:border-[#ddb7ff]/40 hover:bg-[#252229] disabled:pointer-events-none disabled:opacity-50';

function message(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e ?? '');
  return raw.split(/(?:Details:|Docs:|Version:)/i)[0].trim().slice(0, 180) || 'Sign-in failed. Try again.';
}

export default function SignInModal({ isOpen, onClose }: Readonly<{ isOpen: boolean; onClose: () => void }>) {
  if (!isOpen || typeof document === 'undefined') return null;
  return createPortal(<SignInDialog onClose={onClose} />, document.body);
}

function SignInDialog({ onClose }: Readonly<{ onClose: () => void }>) {
  const dialogRef = useTradingDialog(true);
  const { signInWithPasskey, signInWithWallet } = useProbexAccount();
  const { connectors, connectAsync } = useConnect();
  const wallet = useConnection();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showWallets, setShowWallets] = useState(false);

  const run = async (key: string, task: () => Promise<'ok' | 'cancelled'>) => {
    if (busy) return;
    setBusy(key);
    setError(null);
    try {
      if ((await task()) === 'ok') onClose();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(null);
    }
  };

  const continueWithWallet = (connector?: Connector) => run(connector?.uid ?? 'wallet', async () => {
    if (wallet.status !== 'connected' || connector) await connectAsync({ connector: connector ?? connectors[0] });
    return signInWithWallet();
  });

  return (
    <div
      className={`${tradingDesign} fixed inset-0 z-[9999] flex items-center justify-center bg-black/80 p-4 backdrop-blur-md`}
      onClick={() => { if (!busy) onClose(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="signin-title"
        ref={dialogRef}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        className="relative w-full max-w-[440px] rounded-2xl border border-white/[0.1] bg-[#1c1b1b] p-6 text-[#f1eef4] shadow-[0_25px_60px_rgba(0,0,0,0.9)]"
      >
        <button type="button" aria-label="Close" onClick={onClose} className="absolute right-4 top-4 text-[#b0abb5] hover:text-[#f1eef4]">
          <X size={18} />
        </button>
        <h2 id="signin-title" className="text-lg font-semibold">Sign in to Probex</h2>
        <p className="mt-1 text-sm text-[#b0abb5]">
          Your Probex account is a smart account you own. Probex never holds your keys or funds. This is Arc Testnet: test USDC only.
        </p>

        <div className="mt-5 space-y-2">
          <button type="button" className={option} disabled={busy !== null} onClick={() => void run('create', () => signInWithPasskey('register'))}>
            {busy === 'create' ? <Loader2 size={18} className="animate-spin" /> : <Fingerprint size={18} className="text-[#ddb7ff]" />}
            Create account with passkey
          </button>
          <button type="button" className={option} disabled={busy !== null} onClick={() => void run('login', () => signInWithPasskey('login'))}>
            {busy === 'login' ? <Loader2 size={18} className="animate-spin" /> : <KeyRound size={18} className="text-[#ddb7ff]" />}
            Sign in with passkey
          </button>
          <button type="button" className={option} disabled={busy !== null} onClick={() => setShowWallets((v) => !v)}>
            <Wallet size={18} className="text-[#ddb7ff]" />
            Use a wallet
          </button>
          {showWallets && (
            <div className="space-y-2 pl-2">
              {wallet.status === 'connected' && (
                <button type="button" className={option} disabled={busy !== null} onClick={() => void continueWithWallet()}>
                  {busy === 'wallet' && <Loader2 size={16} className="animate-spin" />}
                  Continue with connected wallet
                </button>
              )}
              {connectors.map((connector) => (
                <button key={connector.uid} type="button" className={option} disabled={busy !== null} onClick={() => void continueWithWallet(connector)}>
                  {busy === connector.uid && <Loader2 size={16} className="animate-spin" />}
                  {connector.name}
                </button>
              ))}
              {connectors.length === 0 && <p className="text-sm text-[#b0abb5]">No wallet detected in this browser.</p>}
            </div>
          )}
        </div>

        {error && <p role="alert" className="mt-4 text-sm text-[#ffb4ab]">{error}</p>}
      </div>
    </div>
  );
}
