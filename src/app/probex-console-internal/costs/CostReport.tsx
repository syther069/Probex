import React from 'react';
import type { CostReportData } from '@/lib/ai-cost-report';
import { balanceLine, limitRows, MODE_TEXT, SOURCE_LABEL, usd, type FigureSource } from '@/lib/ai-cost-view';

function Tag({ source }: { source: FigureSource }) {
  return <span className="ml-1 rounded-full border border-rule px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-ink-2">{SOURCE_LABEL[source]}</span>;
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="space-y-2 rounded-2xl border border-rule bg-panel p-4">
    <h2 className="text-lg font-semibold">{title}</h2>
    {children}
  </section>;
}

/** Budget mode, limits, balance, spend per feature and prices. Each figure says where it comes from. */
export default function CostReport({ report }: { report: CostReportData }) {
  const c = report.config;
  const balance = balanceLine(c, report.spend);
  const limits = limitRows(c, report.spend);

  return <div className="space-y-6">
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
        {limits.length ? <div className="overflow-x-auto"><table className="w-full text-left text-sm">
          <thead className="text-xs text-ink-2"><tr><th className="whitespace-nowrap py-1 pr-3">Limit</th><th className="whitespace-nowrap pr-3">Set<Tag source="configured" /></th><th className="whitespace-nowrap pr-3">Recorded</th><th className="whitespace-nowrap pr-3">Left</th></tr></thead>
          <tbody>{limits.map((r) => <tr key={r.name} className="border-t border-rule"><td className="py-1 pr-3">{r.name}</td><td className="pr-3">{r.limit}</td><td className="pr-3">{r.used}</td><td className="pr-3">{r.left}</td></tr>)}</tbody>
        </table></div> : <p className="text-sm text-ink-2">No USD limit is set (X_INTENTS_DAILY_BUDGET_USD, X_INTENTS_MONTHLY_BUDGET_USD, AI_DAILY_BUDGET_USD, AI_MONTHLY_BUDGET_USD).</p>}
        <p className="text-xs text-ink-2">Recorded counts xAI&apos;s billed cost where it reports one, estimates otherwise, and holds still open. Shared limits keep {c.reservePercent}% for features other than X Intents.
          {c.maxPerRunUsd !== null ? ` Most per X Intents run: ${usd(c.maxPerRunUsd)}.` : ''}{c.maxPerCandidateUsd !== null ? ` Most per other-side write-up: ${usd(c.maxPerCandidateUsd)}.` : ''}</p>
      </Card>

      <Card title="xAI balance">
        <p className="text-sm"><strong>{balance.value}</strong><Tag source={balance.source} /></p>
        <p className="text-xs text-ink-2">{balance.note}</p>
      </Card>

      <Card title="By feature, this month (UTC)">
        {report.features.length ? <div className="overflow-x-auto"><table className="w-full text-left text-sm">
          <thead className="text-xs text-ink-2"><tr><th className="whitespace-nowrap py-1 pr-3">Feature</th><th className="whitespace-nowrap pr-3">Calls today</th><th className="whitespace-nowrap pr-3">Today</th><th className="whitespace-nowrap pr-3">Month<Tag source="billed" /></th><th className="whitespace-nowrap pr-3">Month<Tag source="estimated" /></th><th className="whitespace-nowrap pr-3">X posts</th><th className="whitespace-nowrap pr-3">Held</th></tr></thead>
          <tbody>{report.features.map((f) => <tr key={f.feature} className="border-t border-rule">
            <td className="py-1 pr-3">{f.feature}</td>
            <td className="pr-3">{f.day.attempts}{f.day.failedAttempts ? ` (${f.day.failedAttempts} failed)` : ''}</td>
            <td className="pr-3">{usd(f.day.billedUsd + f.day.estimatedUsd)}</td>
            <td className="pr-3">{usd(f.month.billedUsd)}</td>
            <td className="pr-3">{usd(f.month.estimatedUsd)}{f.month.unknownAttempts ? ` + ${f.month.unknownAttempts} unknown` : ''}</td>
            <td className="pr-3">{f.month.xPosts}</td>
            <td className="pr-3">{usd(f.heldUsd)}{f.unreconciledHolds ? ` (${f.unreconciledHolds} unreconciled)` : ''}</td>
          </tr>)}</tbody>
        </table></div> : <p className="text-sm text-ink-2">Nothing recorded this month.</p>}
        <p className="text-xs text-ink-2">Unknown: xAI answered with a server error, so whether it billed is not known (counted as $0). Unreconciled: a run stopped mid-call; its estimate stays counted.</p>
      </Card>

      <Card title="Latest calls">
        {report.recent.length ? <div className="overflow-x-auto"><table className="w-full text-left text-xs">
          <thead className="text-ink-2"><tr><th className="whitespace-nowrap py-1 pr-3">When (UTC)</th><th className="whitespace-nowrap pr-3">Feature</th><th className="whitespace-nowrap pr-3">Result</th><th className="whitespace-nowrap pr-3">Cost</th><th className="whitespace-nowrap pr-3">Key</th><th className="whitespace-nowrap pr-3">X posts</th><th className="whitespace-nowrap pr-3">Time</th></tr></thead>
          <tbody>{report.recent.map((r, i) => <tr key={`${r.at}-${i}`} className="border-t border-rule">
            <td className="py-1 pr-3">{r.at.slice(5, 16).replace('T', ' ')}</td>
            <td className="pr-3">{r.feature}</td>
            <td className="pr-3">{r.outcome}{r.httpStatus ? ` ${r.httpStatus}` : ''}</td>
            <td className="pr-3">{usd(r.costUsd)} <span className="text-ink-2">{r.costSource}</span></td>
            <td className="pr-3">{r.keySlot ?? ''}</td>
            <td className="pr-3">{r.xPosts ?? ''}</td>
            <td className="pr-3">{r.durationMs !== null ? `${(r.durationMs / 1000).toFixed(1)} s` : ''}</td>
          </tr>)}</tbody>
        </table></div> : <p className="text-sm text-ink-2">No calls recorded yet.</p>}
      </Card>

      <Card title="Prices and estimates">
        <p className="text-sm">{report.pricing.model}: ${report.pricing.inputPerM} per 1M input tokens (${report.pricing.cachedInputPerM} cached), ${report.pricing.outputPerM} per 1M output,
          {' '}{usd(report.pricing.xPostPerItem)} per X post fetched, {usd(report.pricing.webSearchPerCall)} per web search.</p>
        <p className="text-xs text-ink-2">Source: {report.pricing.source}. xAI bills what it bills; these rates only fill in when a reply carries no cost.</p>
        <p className="text-sm">Held per X Intents scan: {usd(report.estimates.scanUsd)}<Tag source="estimated" />; per other-side write-up: {usd(report.estimates.counterCaseUsd)}<Tag source="estimated" />.</p>
      </Card>
      <p className="text-xs text-ink-2">Report made {report.generatedAt.slice(0, 19).replace('T', ' ')} UTC.</p>
  </div>;
}
