'use client';

import { useRouter } from 'next/navigation';
import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { buttonClasses } from '@/components/ui/Button';
import { signWithPasskey } from '@/lib/admin/webauthn-browser';
import type { NetworkId } from '@/lib/networks';

type Prepared = { payload: unknown; summary: [string, string][]; waitSeconds: number; options: Parameters<typeof signWithPasskey>[0] };
type Report = { status: 'done' | 'failed' | 'unknown'; message: string; txHash: string | null };
type Confirmed = { id: string; waitSeconds: number; report: Report | null };
type Tone = 'primary' | 'plain' | 'danger';

const VARIANT = { primary: 'primary', plain: 'secondary', danger: 'danger' } as const;
export const button = (tone: Tone) => buttonClasses(VARIANT[tone], 'sm');

export async function post<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' });
  const data = await response.json().catch(() => ({})) as { error?: string; reasons?: string[] };
  if (!response.ok) throw new Error(`${data.error ?? (response.status === 404 ? 'Signed out. Sign in again.' : `Request failed (${response.status})`)}${data.reasons?.length ? `: ${data.reasons.join('; ')}` : ''}`);
  return data as T;
}

const RESULT = { done: 'Done', failed: 'Not done', unknown: 'Unconfirmed' } as const;
/** A settled market moves to another part of the page, and its button goes with it. The toast keeps the result in view. */
const announce = (r: Report) => (r.status === 'done' ? toast.success(r.message, { duration: 10_000 }) : toast.error(`${RESULT[r.status]}: ${r.message}`, { duration: 20_000 }));
const resultText = (r: Report) => `${RESULT[r.status]}: ${r.message}${r.txHash ? ` ${r.txHash}` : ''}`;

/**
 * One console action: the button asks the server for the exact action, the panel shows what will be signed, and the
 * passkey confirms that and nothing else. The second click also gives the browser the user gesture WebAuthn needs.
 */
export function ActionButton({ base, network, kind, input, label, tone = 'plain', disabled = false, busyText = 'Sending and waiting for the chain. This can take up to a minute; keep the page open.' }: {
  base: string; network: NetworkId; kind: string; input: Record<string, unknown>; label: string; tone?: Tone; disabled?: boolean; busyText?: string;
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
    if (report) announce(report);
    setMessage(report ? resultText(report)
      : waitSeconds ? `Confirmed. After ${waitSeconds / 60} minutes, press Run now under Actions: it does not start by itself. You can cancel it there until then.` : 'Confirmed. Its result is under Actions.');
    router.refresh();
  });

  return <div className={prepared || message ? 'w-full space-y-2' : ''}>
    {prepared ? <div role="group" aria-label={`Confirm: ${label}`} className="space-y-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs">
      <dl className="space-y-1">{prepared.summary.map(([name, value], i) => <div key={`${name}-${i}`} className="break-words">
        <dt className="inline text-ink-2">{name}: </dt><dd className="inline text-ink">{value}</dd>
      </div>)}</dl>
      <p className="text-ink-2">{prepared.waitSeconds ? `Can run ${prepared.waitSeconds / 60} minutes after you confirm. You can cancel until it starts.` : 'Runs as soon as you confirm.'}</p>
      <div className="flex gap-2">
        <button type="button" className={button('primary')} disabled={busy} onClick={() => void confirm(prepared)}>{busy ? 'Working' : 'Confirm with passkey'}</button>
        <button type="button" className={button('plain')} disabled={busy} onClick={() => setPrepared(null)}>Back</button>
      </div>
      {busy ? <p role="status" className="text-ink-2">{busyText}</p> : null}
    </div> : <button type="button" className={button(tone)} disabled={busy || disabled} onClick={() => void prepare()}>{busy ? 'Checking' : label}</button>}
    {message ? <p role="status" className="text-xs text-ink [overflow-wrap:anywhere]">{message}</p> : null}
  </div>;
}

/** Cancel, and Run now once the wait is over. `waitMs` is what was left when the server rendered the page, so the browser's clock does not matter. */
export function WaitingButtons({ base, network, id, waitMs }: { base: string; network: NetworkId; id: string; waitMs: number }) {
  const router = useRouter();
  const [due, setDue] = useState(waitMs <= 0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setDue(true), Math.max(0, waitMs));
    return () => clearTimeout(timer);
  }, [waitMs]);
  async function send(work: () => Promise<string>) {
    setBusy(true);
    try { setMessage(await work()); } catch (error) { setMessage(error instanceof Error ? error.message : 'Failed'); }
    setBusy(false);
    router.refresh();
  }
  const run = () => send(async () => {
    const { report } = await post<{ report: Report }>(`${base}/actions/run`, { network, id });
    announce(report);
    return resultText(report);
  });
  const cancel = () => send(async () => { await post(`${base}/actions/cancel`, { network, id }); return 'Cancelled'; });
  return <span className="flex flex-wrap items-center gap-2">
    {due ? <button type="button" className={button('primary')} disabled={busy} onClick={() => void run()}>{busy ? 'Working' : 'Run now'}</button> : null}
    <button type="button" className={button('danger')} disabled={busy} onClick={() => void cancel()}>Cancel</button>
    {message ? <span role="status" className="text-xs [overflow-wrap:anywhere]">{message}</span> : null}
  </span>;
}
