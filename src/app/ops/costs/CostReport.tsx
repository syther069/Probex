'use client';

import React, { useCallback, useEffect, useState } from 'react';
import type { BudgetConfig, SpendSummary } from '@/lib/ai-usage';
import type { FeatureUsage, RecentAttempt } from '@/lib/ai-usage-store';
import { balanceLine, limitRows, MODE_TEXT, SOURCE_LABEL, usd, type FigureSource } from './cost-view';

const KEY = 'arcsignal.opsSecret';
const readSecret = () => { try { return sessionStorage.getItem(KEY) ?? ''; } catch { return ''; } };
const saveSecret = (v: string) => { try { sessionStorage.setItem(KEY, v); } catch { /* private mode */ } };

type Report = {
  ledger: 'ready' | 'missing';
  config: BudgetConfig;
  spend: SpendSummary | null;
  mode: { mode: string; remaining: number | null; limiting: string | null } | null;
  features: FeatureUsage[];
  recent: RecentAttempt[];
  estimates: { scanUsd: number; counterCaseUsd: number };
  pricing: { source: string; model: string; inputPerM: number; cachedInputPerM: number; outputPerM: number; xPostPerItem: number; webSearchPerCall: number };
  generatedAt: string;
};

function Tag({ source }: { source: FigureSource }) {
  return <span className="ml-1 rounded-full border border-rule px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-ink-2">{SOURCE_LABEL[source]}</span>;
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="space-y-2 rounded-2xl border border-rule bg-panel p-4">
    <h2 className="text-lg font-semibold">{title}</h2>
    {children}
  </section>;
}

export default function CostReport() {
  const [secret, setSecret] = useState('');
  const [report, setReport] = useState<Report | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!secret) return;
    try {
      const response = await fetch('/api/ops/costs', { headers: { Authorization: `Bearer ${secret}` } });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`);
      setReport(body as Report);
      setMessage(null);
    } catch (e) { setReport(null); setMessage(e instanceof Error ? e.message : 'Failed'); }
  }, [secret]);

  useEffect(() => { setSecret(readSecret()); }, []);
  useEffect(() => { void load(); }, [load]);

  const c = report?.config;
  const balance = report && c ? balanceLine(c, report.spend) : null;
  const limits = report && c ? limitRows(c, report.spend) : [];

  return <div className="space-y-6">
    <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); saveSecret(secret); void load(); }}>
      <label htmlFor="ops-secret" className="sr-only">Operator secret</label>
      <input id="ops-secret" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="Operator secret"
        className="min-w-0 flex-1 rounded-xl border border-rule bg-sunken px-3 py-2 text-sm outline-none focus:border-ink" />
      <button type="submit" className="rounded-xl border border-ink-3 px-4 py-2 text-sm font-bold text-ink">Load</button>
    </form>
    {message ? <p role="status" className="text-sm text-ink-2">{message}</p> : null}
    {report && c ? <>
      {report.ledger === 'missing' ? <p role="note" className="rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-warning">
        The usage ledger (migration 017) is not applied, so nothing is recorded yet. Settings and prices below are shown as configured.
      </p> : null}

      <Card title="Budget mode">
        <p className="text-sm">
          Enforcement is <strong>{c.enforce ? 'on' : 'off'}</strong><Tag source="configured" />.
          {c.enforce ? ' X Intents holds an estimate before each paid call and refuses calls that would pass a limit.' : ' Usage is recorded; nothing is blocked.'}
        </p>
        {report.mode ? <p className="text-sm text-ink-2">
          {MODE_TEXT[report.mode.mode] ?? report.mode.mode}
          {report.mode.limiting ? ` Tightest limit: ${report.mode.limiting}${report.mode.remaining !== null ? `, ${Math.round(report.mode.remaining * 100)}% left` : ''}.` : ''}
        </p> : null}
      </Card>

      <Card title="Limits">
        {limits.length ? <table className="w-full text-left text-sm">
          <thead className="text-xs text-ink-2"><tr><th className="py-1">Limit</th><th>Set<Tag source="configured" /></th><th>Recorded</th><th>Left</th></tr></thead>
          <tbody>{limits.map((r) => <tr key={r.name} className="border-t border-rule"><td className="py-1">{r.name}</td><td>{r.limit}</td><td>{r.used}</td><td>{r.left}</td></tr>)}</tbody>
        </table> : <p className="text-sm text-ink-2">No USD limit is set (X_INTENTS_DAILY_BUDGET_USD, X_INTENTS_MONTHLY_BUDGET_USD, AI_DAILY_BUDGET_USD, AI_MONTHLY_BUDGET_USD).</p>}
        <p className="text-xs text-ink-2">Recorded counts xAI&apos;s billed cost where it reports one, estimates otherwise, and holds still open. Shared limits keep {c.reservePercent}% for features other than X Intents.
          {c.maxPerRunUsd !== null ? ` Most per X Intents run: ${usd(c.maxPerRunUsd)}.` : ''}{c.maxPerCandidateUsd !== null ? ` Most per other-side write-up: ${usd(c.maxPerCandidateUsd)}.` : ''}</p>
      </Card>

      <Card title="xAI balance">
        <p className="text-sm"><strong>{balance?.value}</strong>{balance ? <Tag source={balance.source} /> : null}</p>
        <p className="text-xs text-ink-2">{balance?.note}</p>
      </Card>

      <Card title="By feature, this month (UTC)">
        {report.features.length ? <table className="w-full text-left text-sm">
          <thead className="text-xs text-ink-2"><tr><th className="py-1">Feature</th><th>Calls today</th><th>Today</th><th>Month<Tag source="billed" /></th><th>Month<Tag source="estimated" /></th><th>X posts</th><th>Held</th></tr></thead>
          <tbody>{report.features.map((f) => <tr key={f.feature} className="border-t border-rule">
            <td className="py-1">{f.feature}</td>
            <td>{f.day.attempts}{f.day.failedAttempts ? ` (${f.day.failedAttempts} failed)` : ''}</td>
            <td>{usd(f.day.billedUsd + f.day.estimatedUsd)}</td>
            <td>{usd(f.month.billedUsd)}</td>
            <td>{usd(f.month.estimatedUsd)}{f.month.unknownAttempts ? ` + ${f.month.unknownAttempts} unknown` : ''}</td>
            <td>{f.month.xPosts}</td>
            <td>{usd(f.heldUsd)}{f.unreconciledHolds ? ` (${f.unreconciledHolds} unreconciled)` : ''}</td>
          </tr>)}</tbody>
        </table> : <p className="text-sm text-ink-2">Nothing recorded this month.</p>}
        <p className="text-xs text-ink-2">Unknown: xAI answered with a server error, so whether it billed is not known (counted as $0). Unreconciled: a run stopped mid-call; its estimate stays counted.</p>
      </Card>

      <Card title="Latest calls">
        {report.recent.length ? <table className="w-full text-left text-xs">
          <thead className="text-ink-2"><tr><th className="py-1">When (UTC)</th><th>Feature</th><th>Result</th><th>Cost</th><th>Key</th><th>X posts</th><th>Time</th></tr></thead>
          <tbody>{report.recent.map((r, i) => <tr key={`${r.at}-${i}`} className="border-t border-rule">
            <td className="py-1">{r.at.slice(5, 16).replace('T', ' ')}</td>
            <td>{r.feature}</td>
            <td>{r.outcome}{r.httpStatus ? ` ${r.httpStatus}` : ''}</td>
            <td>{usd(r.costUsd)} <span className="text-ink-2">{r.costSource}</span></td>
            <td>{r.keySlot ?? ''}</td>
            <td>{r.xPosts ?? ''}</td>
            <td>{r.durationMs !== null ? `${(r.durationMs / 1000).toFixed(1)} s` : ''}</td>
          </tr>)}</tbody>
        </table> : <p className="text-sm text-ink-2">No calls recorded yet.</p>}
      </Card>

      <Card title="Prices and estimates">
        <p className="text-sm">{report.pricing.model}: ${report.pricing.inputPerM} per 1M input tokens (${report.pricing.cachedInputPerM} cached), ${report.pricing.outputPerM} per 1M output,
          {' '}{usd(report.pricing.xPostPerItem)} per X post fetched, {usd(report.pricing.webSearchPerCall)} per web search.</p>
        <p className="text-xs text-ink-2">Source: {report.pricing.source}. xAI bills what it bills; these rates only fill in when a reply carries no cost.</p>
        <p className="text-sm">Held per X Intents scan: {usd(report.estimates.scanUsd)}<Tag source="estimated" />; per other-side write-up: {usd(report.estimates.counterCaseUsd)}<Tag source="estimated" />.</p>
      </Card>
      <p className="text-xs text-ink-2">Report made {report.generatedAt.slice(0, 19).replace('T', ' ')} UTC.</p>
    </> : null}
  </div>;
}
