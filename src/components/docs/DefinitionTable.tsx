import type { ReactNode } from 'react';

export type DefinitionItem = { term: string; definition: ReactNode };

export default function DefinitionTable({ items }: { items: DefinitionItem[] }) {
  return (
    <dl className="my-6 overflow-hidden rounded-xl border border-rule bg-panel">
      {items.map((item) => (
        <div
          key={item.term}
          className="grid gap-1.5 border-b border-rule p-4 last:border-b-0 sm:grid-cols-[200px_1fr] sm:gap-6 sm:px-5 py-4 hover:bg-sunken transition-colors"
        >
          <dt className="text-sm font-semibold text-ink">
            {item.term}
          </dt>
          <dd className="min-w-0 text-sm leading-relaxed text-ink-2">
            {item.definition}
          </dd>
        </div>
      ))}
    </dl>
  );
}


