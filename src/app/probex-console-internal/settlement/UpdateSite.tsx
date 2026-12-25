'use client';

import { useRouter } from 'next/navigation';
import React, { useState } from 'react';
import type { CatchUpReport } from '@/lib/market-indexer';
import type { NetworkId } from '@/lib/networks';
import { updateSite } from '@/lib/site-update';
import { button, post } from '../ActionConfirm';

/** Brings the site's market data up to the chain. One request works for about 40 seconds, so this repeats until it is complete. */
export default function UpdateSite({ base, network }: { base: string; network: NetworkId }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function run() {
    setBusy(true);
    setMessage('Reading the chain. Keep this page open.');
    try {
      await updateSite(async () => (await post<{ sync: CatchUpReport }>(`${base}/actions/sync`, { network })).sync, setMessage);
      setMessage('The site is up to date.');
    } catch (error) {
      setMessage(`Not finished: ${error instanceof Error ? error.message : 'failed'}`);
    }
    setBusy(false);
    router.refresh();
  }
  return <div className="space-y-2">
    <button type="button" className={button('primary')} disabled={busy} onClick={() => void run()}>{busy ? 'Updating' : 'Update site'}</button>
    {message ? <p role="status" className="text-xs text-ink">{message}</p> : null}
  </div>;
}
