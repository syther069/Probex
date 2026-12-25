import React from 'react';
import type { IntentReport } from '@/lib/x-intents-report';
import { usd } from '@/lib/ai-cost-view';

const pct = (v: number | null) => (v === null ? 'n/a' : `${Math.round(v * 100)}%`);
const hrs = (v: number | null) => (v === null ? 'n/a' : v < 48 ? `${v.toFixed(1)} h` : `${(v / 24).toFixed(1)} days`);
const money = (v: number | null) => (v === null ? 'n/a' : usd(v));
const utc = (v: string | null) => (v ? `${v.slice(0, 16).replace('T', ' ')} UTC` : 'never');

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="space-y-2 rounded-2xl border border-rule bg-panel p-4">
    <h2 className="text-lg font-semibold">{title}</h2>
    {children}
  </section>;
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return <div className="flex justify-between gap-4 border-t border-rule py-1 text-sm first:border-t-0"><span className="text-ink-2">{label}</span><span>{value}</span></div>;
}

const COST_NOTE: Record<IntentReport['cost']['status'], string> = {
  recorded: 'X Intents spend in the usage ledger for this window, divided by the drafts, approvals and publications since the ledger recorded its first X Intents call. An average, not a cost per item.',
  no_usage: 'The usage ledger has no X Intents calls in this window, so there is nothing to average.',
  ledger_missing: 'The usage ledger (migration 017) is not applied, so spend is unknown.',
};

/** The X Intents performance report. Display only: nothing here changes scoring or publishing. */
export default function ReportBody({ report }: { report: IntentReport }) {
  const d = report.discovery;
  const t = report.trading;
  const s = report.settlement;
  const c = report.cost;
  const f = c.funnel;
  const p = report.pipeline;
  const ids = (list: string[]) => (list.length ? `${list.length}: ${list.slice(0, 5).join(', ')}${list.length > 5 ? ', ...' : ''}` : 'none');
  return <div className="space-y-6">
    <p className="text-sm text-ink-2">
      {report.testnet ? 'Arc testnet' : 'Arc mainnet'} (chain {report.chainId}) only, drafts and runs from the last {report.windowDays} days.
      Figures count only what is stored; nothing here changes scoring or publishing.
    </p>

    <Card title="Pipeline">
      <Row label="Last scan" value={p.lastScan ? `${utc(p.lastScan.startedAt)}${p.lastScan.finishedAt ? '' : ' (not finished)'} · ${p.lastScan.drafted} drafts · ${p.lastScan.grokCalls} Grok calls` : 'none in this window'} />
      {p.lastScan?.id ? <Row label="Scan run" value={<code className="text-xs">{p.lastScan.id}</code>} /> : null}
      <Row label="Last enrich pass" value={p.lastEnrich ? `${utc(p.lastEnrich.at)}${p.lastEnrich.passId ? ` (pass ${p.lastEnrich.passId.slice(0, 8)})` : ''}` : 'none yet'} />
      <Row label="Drafts waiting for review" value={p.drafts} />
      {Object.entries(p.research).map(([state, n]) => <Row key={state} label={`Research: ${state === 'none' ? 'not started' : state.replace(/_/g, ' ')}`} value={n} />)}
      <Row label="Overdue (scan finished over an hour ago, not researched)" value={ids(p.overdue)} />
      <Row label="Waiting or failed with no reason recorded" value={ids(p.reasonMissing)} />
      <Row label="Abandoned (every lease expired; needs the operator)" value={ids(p.abandoned)} />
      <p className="text-xs text-ink-2">Research runs only in enrich passes (X_INTENTS_ENRICH_PASS); nothing here publishes or approves anything.</p>
    </Card>

    <Card title="Discovery and review">
      <Row label="Runs" value={`${d.runs} (${d.grokCalls} Grok calls, ${d.runErrors} run errors)`} />
      <Row label="Drafts saved" value={d.drafts} />
      <Row label="Dropped by the checks before saving" value={d.codeRejected} />
      <Row label="Decided by you" value={`${d.decided} (${d.approved} approved, ${d.rejected} rejected)`} />
      <Row label="Approval rate" value={pct(d.approvalRate)} />
      <Row label="Approved with edited wording" value={`${d.edited} (recorded from 14 Dec 2026)`} />
      <Row label="Median time from draft to decision" value={hrs(d.medianHoursToDecision)} />
      <Row label="Waiting for review / expired unreviewed" value={`${d.pending} / ${d.expired}`} />
      {d.rejectionReasons.length ? <>
        <h3 className="pt-2 text-sm font-semibold">Why the checks dropped candidates</h3>
        <ul className="space-y-1 text-sm">{d.rejectionReasons.slice(0, 12).map((r) => <li key={r.reason}><span className="font-mono">{r.count}×</span> {r.reason}</li>)}</ul>
      </> : null}
    </Card>

    <Card title="By category">
      {report.byCategory.length ? <div className="overflow-x-auto"><table className="w-full text-left text-sm">
        <thead className="text-xs text-ink-2"><tr><th className="whitespace-nowrap py-1 pr-3">Category</th><th className="whitespace-nowrap pr-3">Drafts</th><th className="whitespace-nowrap pr-3">Approved</th><th className="whitespace-nowrap pr-3">Rejected</th><th className="whitespace-nowrap pr-3">Published</th></tr></thead>
        <tbody>{report.byCategory.map((r) => <tr key={r.category} className="border-t border-rule">
          <td className="py-1 pr-3">{r.category}</td><td className="pr-3">{r.drafts}</td><td className="pr-3">{r.approved}</td><td className="pr-3">{r.rejected}</td><td className="pr-3">{r.published}</td>
        </tr>)}</tbody>
      </table></div> : <p className="text-sm text-ink-2">No drafts in this window.</p>}
    </Card>

    <Card title="Trading on published markets">
      <Row label="Markets" value={t.summary.markets} />
      <Row label="With at least one trade" value={t.summary.withTrades} />
      <Row label="Traded both ways (YES and NO bought)" value={t.summary.bothDirections} />
      <Row label="No trades" value={t.summary.zeroTrades} />
      <Row label="Median trades per market" value={t.summary.medianTrades ?? 'n/a'} />
      <Row label="Median volume" value={t.summary.medianVolumeUsdc === null ? 'not recorded' : `${t.summary.medianVolumeUsdc.toFixed(2)} USDC`} />
      {t.markets.length ? <div className="overflow-x-auto"><table className="w-full text-left text-xs">
        <thead className="text-ink-2"><tr><th className="whitespace-nowrap py-1 pr-3">Question</th><th className="whitespace-nowrap pr-3">State</th><th className="whitespace-nowrap pr-3">Trades</th><th className="whitespace-nowrap pr-3">Both ways</th><th className="whitespace-nowrap pr-3">Volume (USDC)</th><th className="whitespace-nowrap pr-3">Traders</th></tr></thead>
        <tbody>{t.markets.map((m) => <tr key={m.intentId} className="border-t border-rule">
          <td className="py-1 pr-2">{m.question}</td>
          {m.trades === null
            ? <td colSpan={5} className="text-ink-2">Not in the market index yet</td>
            : <><td className="pr-3">{m.marketState}</td><td className="pr-3">{m.trades}</td><td className="pr-3">{m.bothDirections ? 'yes' : 'no'}</td>
              <td className="pr-3">{m.volumeUsdc === null ? 'not recorded' : m.volumeUsdc.toFixed(2)}</td><td className="pr-3">{m.traders ?? 'not recorded'}</td></>}
        </tr>)}</tbody>
      </table></div> : <p className="text-sm text-ink-2">No published markets in this window.</p>}
      <p className="text-xs text-ink-2">A trade is one swap in the market&apos;s pool: every buy or sell makes one, adding liquidity makes none.
        {t.router === 'not_indexed'
          ? ' USDC volume and unique traders are not recorded: the index holds no router buys or sells on this network yet.'
          : ' Volume is USDC paid in by router buys plus USDC paid out by router sells; collateral and starting liquidity are not counted.'}
        {' '}Index last updated: {utc(t.indexUpdatedAt)}; trades since then are not counted.</p>
    </Card>

    <Card title="Settlement">
      <Row label="Open / closed / resolved / voided" value={`${s.byState.OPEN} / ${s.byState.CLOSED} / ${s.byState.RESOLVED} / ${s.byState.VOIDED}`} />
      {s.byState.unknown ? <Row label="Not in the market index" value={s.byState.unknown} /> : null}
      <Row label="Outcomes YES / NO / undetermined" value={`${s.outcomes.YES} / ${s.outcomes.NO} / ${s.outcomes.UNDETERMINED}`} />
      {s.publishFailures.length ? <>
        <h3 className="pt-2 text-sm font-semibold">Approved but not published</h3>
        <ul className="space-y-1 text-sm">{s.publishFailures.map((f) => <li key={f.intentId}>{f.question} <span className="text-ink-2">({f.error ?? 'no reason stored'})</span></li>)}</ul>
      </> : null}
      <p className="text-xs text-ink-2">States come from the market index, last updated {utc(t.indexUpdatedAt)}; a market that closed since then still reads open here.</p>
    </Card>

    <Card title="Research cost">
      <Row label="X Intents spend" value={c.totalUsd === null ? 'unknown' : `${usd(c.totalUsd)} over ${c.attempts} calls`} />
      {c.unknownAttempts ? <Row label="Calls with unknown cost (counted as $0)" value={c.unknownAttempts} /> : null}
      <Row label="Provider failure rate" value={pct(c.failureRate)} />
      <Row label="Per draft saved" value={money(c.perDraftUsd)} />
      <Row label="Per approved market" value={money(c.perApprovedUsd)} />
      <Row label="Per published market" value={money(c.perPublishedUsd)} />
      <h3 className="pt-2 text-sm font-semibold">Cost funnel</h3>
      <Row label={`Per scan (${f.scans})`} value={money(f.perScanUsd)} />
      <Row label={`Per topic found, before the checks (${f.topics})`} value={money(f.perTopicUsd)} />
      <Row label={`Per valid draft (${f.valid})`} value={money(f.perValidUsd)} />
      <Row label={`Per researched draft (${f.researched})`} value={money(f.perResearchedUsd)} />
      <Row label={`Per approved (${f.approved})`} value={money(f.perApprovedUsd)} />
      <Row label={`Per published (${f.published})`} value={money(f.perPublishedUsd)} />
      <Row label={`Per traded market (${f.traded})`} value={money(f.perTradedUsd)} />
      <p className="text-xs text-ink-2">{COST_NOTE[c.status]}{c.since ? ` First X Intents call recorded: ${utc(c.since)}.` : ''}</p>
    </Card>

    <Card title="Not measured">
      <ul className="space-y-1 text-sm">{report.notMeasured.map((m) => <li key={m.metric}><strong>{m.metric}</strong>: <span className="text-ink-2">{m.why}</span></li>)}</ul>
    </Card>
    <p className="text-xs text-ink-2">Report made {utc(report.generatedAt)}.</p>
  </div>;
}
