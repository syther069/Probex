const steps = [
  {
    title: 'Pick a question',
    body: 'Each market asks one question with a fixed close time and names the source that decides it. The rules are on the market page before you trade.',
  },
  {
    title: 'Read the AI forecast',
    body: 'AI agents estimate the chance of YES and say how many of them agree. Compare that with the market price: where they differ is where you have a view to take.',
  },
  {
    title: 'Buy YES or NO, then settle on Arc',
    body: 'Shares cost between 0 and 1 USDC and you can sell before trading stops. After the close a result is proposed from the named source, a dispute window runs, and each winning share pays 1 USDC.',
  },
];

export default function HowItWorks() {
  return (
    <section id="how-it-works" aria-labelledby="how-heading" className="scroll-mt-24 border-t border-rule py-12 sm:py-16 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] lg:gap-16">
      <h2 id="how-heading" className="text-2xl font-semibold tracking-tight text-ink">How it works</h2>
      <ol className="mt-6 lg:mt-0">
        {steps.map((step, i) => (
          <li key={step.title} className="grid grid-cols-[2.5rem_minmax(0,1fr)] gap-x-4 border-b border-rule py-6 first:pt-0 last:border-b-0 last:pb-0">
            <span aria-hidden className="font-mono text-lg leading-7 text-ink-3 num">{i + 1}</span>
            <div>
              <h3 className="text-lg font-medium leading-7 text-ink">{step.title}</h3>
              <p className="mt-2 max-w-reading text-[15px] leading-relaxed text-ink-2">{step.body}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
