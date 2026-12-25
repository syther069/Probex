'use client';

import React, { useState } from 'react';
import type { NetworkId } from '@/lib/networks';
import { ActionButton } from '../ActionConfirm';

const FIELDS = [
  ['url', 'Source link (https)'], ['archiveUrl', 'Archived copy (https)'], ['archiveHash', 'SHA-256 of the archived copy'], ['note', 'Note'],
] as const;

type Props = {
  base: string; network: NetworkId; marketId: string;
  /** `market.result` also requests resolution when that was not done yet. */
  kind?: 'market.propose' | 'market.result'; label?: string;
  /** The market's own source, filled in to save typing. The result is never filled in. */
  source?: string | null;
  disabled?: boolean;
};

/** The result and what it is based on. The server checks both, then shows the exact proposal before the passkey. */
export default function ProposeForm({ base, network, marketId, kind = 'market.propose', label = 'Propose result', source = null, disabled = false }: Props) {
  const [result, setResult] = useState('');
  const [evidence, setEvidence] = useState<Record<string, string>>({ url: source ?? '' });
  const mainnet = network === 'mainnet';
  // The archived copy is required on mainnet only, so the test network does not ask for it.
  const fields = FIELDS.filter(([name]) => mainnet || name === 'url' || name === 'note');
  const field = 'mt-1 w-full rounded-lg border border-rule bg-sunken px-3 py-2 text-sm text-ink outline-none focus:border-ink';
  return <div className="w-full space-y-2 text-xs">
    <label className="block">Result
      <select className={field} value={result} onChange={(e) => setResult(e.target.value)}>
        <option value="">Choose</option><option value="YES">YES</option><option value="NO">NO</option><option value="VOID">Void (refund both sides)</option>
      </select>
    </label>
    {fields.map(([name, text]) => <label key={name} className="block">{text}{name === 'note' ? ', optional' : ''}
      <input className={field} value={evidence[name] ?? ''} autoComplete="off" spellCheck={false} onChange={(e) => setEvidence((all) => ({ ...all, [name]: e.target.value }))} />
    </label>)}
    <ActionButton base={base} network={network} kind={kind} label={label} tone="primary" disabled={disabled || !result || !evidence.url?.trim()}
      input={{ marketId, result, evidence }} />
  </div>;
}
