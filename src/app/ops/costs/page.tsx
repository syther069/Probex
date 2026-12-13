import CostReport from './CostReport';

export const metadata = { title: 'AI costs | Probex ops', robots: { index: false, follow: false } };

export default function CostsPage() {
  return <main className="mx-auto max-w-4xl space-y-6 px-4 py-10 text-ink">
    <header>
      <p className="text-xs uppercase tracking-wider text-ink">Operator</p>
      <h1 className="mt-2 text-3xl font-semibold">AI costs</h1>
      <p className="mt-2 max-w-2xl text-sm text-ink-2">What the Grok features cost, from the usage ledger. Every figure says where it comes from:
        billed by xAI, estimated from the published rates, your setting, or unknown.</p>
    </header>
    <CostReport />
  </main>;
}
