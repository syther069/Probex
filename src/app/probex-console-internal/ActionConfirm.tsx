'use client';

import { useRouter } from 'next/navigation';
import React, { useState } from 'react';
import { signWithPasskey } from '@/lib/admin/webauthn-browser';
import type { NetworkId } from '@/lib/networks';

type Prepared = { payload: unknown; summary: [string, string][]; waitSeconds: number; options: Parameters<typeof signWithPasskey>[0] };
type Confirmed = { id: string; waitSeconds: number; report: { status: 'done' | 'failed' | 'unknown'; message: string; txHash: string | null } | null };
type Tone = 'primary' | 'plain' | 'danger';

const TONE: Record<Tone, string> = {
  primary: 'border-ink-3 text-ink', plain: 'border-rule text-ink-2', danger: 'border-danger/50 text-danger',
};
const button = (tone: Tone) => `rounded-lg border px-3 py-1.5 text-xs font-bold disabled:opacity-40 ${TONE[tone]}`;

async function post<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' });
  const data = await response.json().catch(() => ({})) as { error?: string; reasons?: string[] };
  if (!response.ok) throw new Error(`${data.error ?? (response.status === 404 ? 'Signed out. Sign in again.' : `Request failed (${response.status})`)}${data.reasons?.length ? `: ${data.reasons.join('; ')}` : ''}`);
  return data as T;
}

const RESULT = { done: 'Done', failed: 'Not done', unknown: 'Unconfirmed' } as const;

/**
 * One console action: the button asks the server for the exact action, the panel shows what will be signed, and the
 * passkey confirms that and nothing else. The second click also gives the browser the user gesture WebAuthn needs.
 */
export function ActionButton({ base, network, kind, input, label, tone = 'plain', disabled = false }: {
  base: string; network: NetworkId; kind: string; input: Record<string, unknown>; label: string; tone?: Tone; disabled?: boolean;
}) {
  const router = useRouter();
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function attempt(work: () => Promise<void>) {
    setBusy(true);
    setMessage('');
    try { await work(); } catch (error) {
      setPrepared(null);
      setMessage(error instanceof Error ? error.message : 'Failed');
    } finally { setBusy(false); }
  }
  const prepare = () => attempt(async () => setPrepared(await post<Prepared>(`${base}/actions/prepare`, { network, kind, input })));
  const confirm = (p: Prepared) => attempt(async () => {
    const response = await signWithPasskey(p.options);
    const { report, waitSeconds } = await post<Confirmed>(`${base}/actions/confirm`, { network, kind, payload: p.payload, response });
    setPrepared(null);
    setMessage(report ? `${RESULT[report.status]}: ${report.message}${report.txHash ? ` ${report.txHash}` : ''}` 
      : waitSeconds ? `Confirmed. It runs after ${waitSeconds / 60} minutes; cancel it under Actions before then.` : 'Confirmed. Its result is under Actions.');
    router.refresh();
  });

  return <div className={prepared || message ? 'w-full space-y-2' : ''}>
    {prepared ? <div role="group" aria-label={`Confirm: ${label}`} className="space-y-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs">
      <dl className="space-y-1">{prepared.summary.map(([name, value], i) => <div key={`${name}-${i}`} className="break-words">
        <dt className="inline text-ink-2">{name}: </dt><dd className="inline text-ink">{value}</dd>
      </div>)}</dl>
      <p className="text-ink-2">{prepared.waitSeconds ? `Runs ${prepared.waitSeconds / 60} minutes after you confirm. You can cancel until then.` : 'Runs as soon as you confirm.'}</p>
      <div className="flex gap-2">
        <button type="button" className={button('primary')} disabled={busy} onClick={() => void confirm(prepared)}>{busy ? 'Working' : 'Confirm with passkey'}</button>
        <button type="button" className={button('plain')} disabled={busy} onClick={() => setPrepared(null)}>Back</button>
      </div>
    </div> : <button type="button" className={button(tone)} disabled={busy || disabled} onClick={() => void prepare()}>{busy ? 'Checking' : label}</button>}
    {message ? <p role="status" className="break-all text-xs text-ink">{message}</p> : null}
  </div>;
}

export function CancelButton({ base, network, id }: { base: string; network: NetworkId; id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function cancel() {
    setBusy(true);
    try {
      await post(`${base}/actions/cancel`, { network, id });
      setMessage('Cancelled');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Failed'); }
    setBusy(false);
    router.refresh();
  }
  return <span className="flex items-center gap-2">
    <button type="button" className={button('danger')} disabled={busy} onClick={() => void cancel()}>Cancel</button>
    {message ? <span role="status" className="text-xs">{message}</span> : null}
  </span>;
}
