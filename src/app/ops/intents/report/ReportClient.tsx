'use client';

import React, { useCallback, useEffect, useState } from 'react';
import type { IntentReport } from '@/lib/x-intents-report';
import ReportBody from './ReportBody';

const KEY = 'arcsignal.opsSecret';
const readSecret = () => { try { return sessionStorage.getItem(KEY) ?? ''; } catch { return ''; } };
const saveSecret = (v: string) => { try { sessionStorage.setItem(KEY, v); } catch { /* private mode */ } };

export default function ReportClient() {
  const [secret, setSecret] = useState('');
  const [days, setDays] = useState(30);
  const [report, setReport] = useState<IntentReport | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!secret) return;
    try {
      const response = await fetch(`/api/ops/intents/report?days=${days}`, { headers: { Authorization: `Bearer ${secret}` } });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`);
      setReport(body as IntentReport);
      setMessage(null);
    } catch (e) { setReport(null); setMessage(e instanceof Error ? e.message : 'Failed'); }
  }, [secret, days]);

  useEffect(() => { setSecret(readSecret()); }, []);
  useEffect(() => { void load(); }, [load]);

  return <div className="space-y-6">
    <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); saveSecret(secret); void load(); }}>
      <label htmlFor="ops-secret" className="sr-only">Operator secret</label>
      <input id="ops-secret" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="Operator secret"
        className="min-w-0 flex-1 rounded-xl border border-rule bg-sunken px-3 py-2 text-sm outline-none focus:border-ink" />
      <label htmlFor="report-days" className="sr-only">Window</label>
      <select id="report-days" value={days} onChange={(e) => setDays(Number(e.target.value))}
        className="rounded-xl border border-rule bg-sunken px-3 py-2 text-sm">
        <option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option>
      </select>
      <button type="submit" className="rounded-xl border border-ink-3 px-4 py-2 text-sm font-bold text-ink">Load</button>
    </form>
    {message ? <p role="status" className="text-sm text-ink-2">{message}</p> : null}
    {report ? <ReportBody report={report} /> : null}
  </div>;
}
