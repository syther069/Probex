'use client';

import React, { useState } from 'react';
import type { NetworkId } from '@/lib/networks';
import { ActionButton } from '../ActionConfirm';

/** V3: closing early needs a reason and its source. The hash of both goes on chain. */
export default function CloseForm({ base, network, intentId }: { base: string; network: NetworkId; intentId: string }) {
  const [text, setText] = useState('');
  const [url, setUrl] = useState('');
  const field = 'mt-1 w-full rounded-lg border border-rule bg-sunken px-3 py-2 text-sm text-ink outline-none focus:border-ink';
  return <details className="text-xs"><summary className="cursor-pointer text-ink-2">Result already published? Close trading now</summary>
    <div className="mt-2 space-y-2">
      <label className="block">Why trading closes early (10 to 500 characters)
        <textarea className={field} rows={2} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <label className="block">Where the result was published (https)
        <input className={field} value={url} autoComplete="off" spellCheck={false} onChange={(e) => setUrl(e.target.value)} />
      </label>
      <ActionButton base={base} network={network} kind="market.close" label="Close trading now" tone="danger" disabled={text.trim().length < 10 || !url.trim()}
        input={{ id: intentId, reason: { text, url } }} />
    </div>
  </details>;
}
