'use client';

import { useState } from 'react';
import { useConnect, useConnection, type Connector } from 'wagmi';
import { ChevronRight, Fingerprint, KeyRound, Loader2, Wallet } from 'lucide-react';
import Sheet from '@/components/ui/Sheet';
import Button from '@/components/ui/Button';
import { cx } from '@/components/ui/cx';
import { activeArcNetwork, activeArcNetworkId } from '@/lib/arc-network';
import { useProbexAccount } from '@/lib/account/useProbexAccount';

const option = 'flex w-full items-center gap-3 rounded-lg border border-rule bg-panel px-4 py-3 text-left transition-colors duration-150 hover:border-rule-strong hover:bg-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta disabled:pointer-events-none disabled:opacity-50';

function message(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e ?? '');
  return raw.split(/(?:Details:|Docs:|Version:)/i)[0].trim().slice(0, 180) || 'Sign-in failed. Try again.';
}

export default function SignInModal({ isOpen, onClose }: Readonly<{ isOpen: boolean; onClose: () => void }>) {
  if (!isOpen) return null;
  return <SignInDialog onClose={onClose} />;
}

function Option({ icon, title, detail, busy, disabled, onClick, recommended }: {
  icon: React.ReactNode; title: string; detail?: string; busy?: boolean; disabled?: boolean; onClick: () => void; recommended?: boolean;
}) {
  return (
    <button type="button" className={option} disabled={disabled} onClick={onClick} aria-busy={busy || undefined}>
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sunken text-ink">
        {busy ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2 text-sm font-medium text-ink">
          {title}
          {recommended && <span className="rounded bg-sunken px-1.5 py-0.5 text-[11px] font-medium text-ink-2">Recommended</span>}
        </span>
        {detail && <span className="mt-0.5 block text-xs text-ink-3">{detail}</span>}
      </span>
      <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-ink-3" />
    </button>
  );
}

function SignInDialog({ onClose }: Readonly<{ onClose: () => void }>) {
  const { signInWithPasskey, signInWithWallet } = useProbexAccount();
  const { connectors, connectAsync } = useConnect();
  const wallet = useConnection();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showWallets, setShowWallets] = useState(false);
  const testnet = activeArcNetworkId === 'testnet';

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
    <Sheet
      open
      onClose={() => { if (!busy) onClose(); }}
      title="Sign in to Probex"
      description={`Your Probex account is a smart account you own. Probex never holds your keys or funds.${testnet ? ` This is ${activeArcNetwork.name}: test USDC only.` : ''}`}
      footer={busy ? (
        <div className="flex items-center justify-between gap-3 text-sm text-ink-2">
          <span role="status">Waiting for your {busy === 'create' || busy === 'login' ? 'passkey' : 'wallet'}…</span>
          <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
        </div>
      ) : undefined}
    >
      <div className="space-y-2">
        <Option
          recommended
          icon={<Fingerprint aria-hidden className="h-4 w-4" />}
          title="Create account with passkey"
          detail="Uses Face ID, Touch ID or your device PIN. No seed phrase."
          busy={busy === 'create'}
          disabled={busy !== null}
          onClick={() => void run('create', () => signInWithPasskey('register'))}
        />
        <Option
          icon={<KeyRound aria-hidden className="h-4 w-4" />}
          title="Sign in with passkey"
          busy={busy === 'login'}
          disabled={busy !== null}
          onClick={() => void run('login', () => signInWithPasskey('login'))}
        />
        <Option
          icon={<Wallet aria-hidden className="h-4 w-4" />}
          title="Use a wallet"
          detail="MetaMask, Rabby, Coinbase Wallet and others."
          disabled={busy !== null}
          onClick={() => setShowWallets((v) => !v)}
        />
        {showWallets && (
          <div className="space-y-1.5 border-l border-rule pl-3">
            {wallet.status === 'connected' && (
              <button type="button" className={cx(option, 'py-2.5 text-sm text-ink')} disabled={busy !== null} onClick={() => void continueWithWallet()}>
                {busy === 'wallet' && <Loader2 aria-hidden className="h-4 w-4 animate-spin" />}
                Continue with connected wallet
              </button>
            )}
            {connectors.map((connector) => (
              <button key={connector.uid} type="button" className={cx(option, 'py-2.5 text-sm text-ink')} disabled={busy !== null} onClick={() => void continueWithWallet(connector)}>
                {busy === connector.uid && <Loader2 aria-hidden className="h-4 w-4 animate-spin" />}
                {connector.name}
              </button>
            ))}
            {connectors.length === 0 && <p className="text-sm text-ink-2">No wallet detected in this browser.</p>}
          </div>
        )}
      </div>

      {error && <p role="alert" className="mt-4 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2.5 text-sm text-danger">{error}</p>}
    </Sheet>
  );
}
