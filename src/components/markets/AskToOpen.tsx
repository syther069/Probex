'use client';

import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { useSignMessage } from 'wagmi';
import Button from '@/components/ui/Button';
import { useWallet } from '@/hooks/useWallet';
import { askMessage } from '@/lib/listing-ask';
import { networkPath } from '@/lib/network-selection';
import { isUserCancel } from '@/lib/user-cancel';

const WalletModal = dynamic(() => import('@/components/wallet/WalletModal'), { ssr: false });
const key = (marketId: string, address: string) => `probex.asked:${marketId}:${address.toLowerCase()}`;

/** One free signature that asks for this market. The server keeps one request per wallet and never says how many there are. */
export default function AskToOpen({ marketId, question, fingerprint }: { marketId: string; question: string; fingerprint: string }) {
  const { address, isConnected } = useWallet();
  const { signMessageAsync } = useSignMessage();
  const [connecting, setConnecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setError('');
    try { setAsked(Boolean(address && localStorage.getItem(key(marketId, address)))); } catch { setAsked(false); }
  }, [address, marketId]);

  const ask = async () => {
    if (!isConnected || !address) { setConnecting(true); return; }
    setBusy(true);
    setError('');
    try {
      const at = new Date().toISOString();
      const signature = await signMessageAsync({ account: address, message: askMessage({ question, marketId, fingerprint }, address, at) });
      const response = await fetch(networkPath('/api/listings/ask', 'mainnet'), {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ marketId, address, at, signature }),
      });
      if (!response.ok) {
        const { error: reason } = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(reason ?? 'Your request could not be saved. Try again.');
      }
      setAsked(true);
      try { localStorage.setItem(key(marketId, address), '1'); } catch { /* storage unavailable */ }
    } catch (e) {
      setError(isUserCancel(e) ? 'You cancelled the signature. Nothing was sent.' : e instanceof Error ? e.message : 'Your request could not be saved. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      {asked ? <p role="status" className="text-sm font-medium text-ink">You asked for this market. Thank you.</p> : (
        <>
          <Button onClick={() => void ask()} loading={busy}>{isConnected ? 'Ask to open' : 'Connect a wallet to ask'}</Button>
          <p className="text-xs text-ink-2">Free: your wallet signs a text, not a transaction. Asking does not promise that the market opens.</p>
        </>
      )}
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      {connecting ? <WalletModal isOpen onClose={() => setConnecting(false)} /> : null}
    </div>
  );
}
