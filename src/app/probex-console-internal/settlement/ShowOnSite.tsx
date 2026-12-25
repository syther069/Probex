'use client';

import { useRouter } from 'next/navigation';
import React, { useState } from 'react';
import type { NetworkId } from '@/lib/networks';
import { button, post } from '../ActionConfirm';

/** Markets whose state on the public pages is older than the chain, with one quick request that brings the states up to date. */
export default function ShowOnSite({ base, network, finished, moved }: { base: string; network: NetworkId; finished: number; moved: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const count = finished + moved;
  if (!count) return message ? <p role="status" className="text-sm text-success">{message}</p> : null;
  async function run() {
    setBusy(true);
    setMessage('');
    try {
      const { updated } = await post<{ updated: number }>(`${base}/actions/states`, { network });
      setMessage(`Done: ${updated} market${updated === 1 ? '' : 's'} brought up to date. The public pages show it within a minute.`);
      router.refresh();
    } catch (error) {
      setMessage(`Not done: ${error instanceof Error ? error.message : 'failed'}`);
    }
    setBusy(false);
  }
  const one = count === 1;
  return <div role="status" className="space-y-2 rounded-2xl border border-warning/40 bg-warning/10 p-4 text-sm">
    <p className="text-ink">{finished
      ? `${finished} market${finished === 1 ? ' is' : 's are'} final on chain, but the site still shows ${finished === 1 ? 'it' : 'them'} as waiting, so nobody can see the result or claim yet.`
      : `${moved} market${one ? ' has' : 's have'} moved on chain, and the site still shows the older state.`}</p>
    <button type="button" className={button('primary')} disabled={busy} onClick={() => void run()}>{busy ? 'Updating' : `Show ${one ? 'it' : 'them'} on the site`}</button>
    {message ? <p className="text-xs text-ink">{message}</p> : null}
  </div>;
}
