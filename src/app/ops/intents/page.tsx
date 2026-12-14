import IntentReview from './IntentReview';

export const metadata = { title: 'X Intents | Probex ops', robots: { index: false, follow: false } };

export default function IntentsPage() {
  return <main className="mx-auto max-w-4xl space-y-6 px-4 py-10 text-ink">
    <header>
      <p className="text-xs uppercase tracking-wider text-ink">Operator</p>
      <h1 className="mt-2 text-3xl font-semibold">X Intents</h1>
      <p className="mt-2 max-w-2xl text-sm text-ink-2">Grok drafts YES/NO questions from topics trending on X, each with an official source and a settlement rule. Nothing goes on chain until you approve it here. Approved intents are published on testnet by the publish job.</p>
      <p className="mt-2 text-sm"><a href="/ops/intents/report" className="underline">Performance report</a></p>
    </header>
    <IntentReview />
  </main>;
}
