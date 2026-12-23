'use client';

import React, { useState } from 'react';
import type { NetworkId } from '@/lib/networks';
import { ActionButton } from '../ActionConfirm';

const FIELDS = [
  ['url', 'Source link (https)'], ['archiveUrl', 'Archived copy (https)'], ['archiveHash', 'SHA-256 of the archived copy'], ['note', 'Note'],
] as const;

/** The result and what it is based on. The server checks both, then shows the exact proposal before the passkey. */
export default function ProposeForm({ base, network, intentId }: { base: string; network: NetworkId; intentId: string }) {
  const [result, setResult] = useState('');
  const [evidence, setEvidence] = useState<Record<string, string>>({});
  const mainnet = network === 'mainnet';
  const field = 'mt-1 w-full rounded-lg border border-rule bg-sunken px-3 py-2 text-sm text-ink outline-none focus:border-ink';
  return <div className="w-full space-y-2 text-xs">
    <label className="block">Result
      <select className={field} value={result} onChange={(e) => setResult(e.target.value)}>
        <option value="">Choose</option><option value="YES">YES</option><option value="NO">NO</option><option value="VOID">Void (refund both sides)</option>
      </select>
    </label>
    {FIELDS.map(([name, label]) => <label key={name} className="block">{label}{name === 'url' || (mainnet && name !== 'note') ? '' : ', optional'}
      <input className={field} value={evidence[name] ?? ''} autoComplete="off" spellCheck={false} onChange={(e) => setEvidence((all) => ({ ...all, [name]: e.target.value }))} />
    </label>)}
    <ActionButton base={base} network={network} kind="market.propose" label="Propose result" tone="primary" disabled={!result || !evidence.url?.trim()}
      input={{ id: intentId, result, evidence }} />
  </div>;
}
