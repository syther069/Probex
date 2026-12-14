import ReportClient from './ReportClient';

export const metadata = { title: 'X Intents report | Probex ops', robots: { index: false, follow: false } };

export default function IntentsReportPage() {
  return <main className="mx-auto max-w-4xl space-y-6 px-4 py-10 text-ink">
    <header>
      <p className="text-xs uppercase tracking-wider text-ink">Operator</p>
      <h1 className="mt-2 text-3xl font-semibold">X Intents report</h1>
      <p className="mt-2 max-w-2xl text-sm text-ink-2">How generated markets did: what was drafted and dropped, what you approved, whether published markets
        traded, how they settled and what the research cost. Anything not recorded is listed as not measured.</p>
    </header>
    <ReportClient />
  </main>;
}
