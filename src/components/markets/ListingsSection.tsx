import Link from 'next/link';
import { formatDateTime } from '@/lib/format-time';
import { networkPath } from '@/lib/network-selection';
import type { Listing } from '@/lib/market-listings';

/** Mainnet markets that do not exist on Arc yet. They have no price, pool or volume, so none is shown. Null: the read failed. */
export default function ListingsSection({ listings }: { listings: Pick<Listing, 'marketId' | 'question' | 'closeTime'>[] | null }) {
  if (listings?.length === 0) return null;
  return (
    <section aria-label="Not open for trading yet" className="space-y-2 pt-4">
      <h2 className="text-sm font-medium text-ink">Not open for trading yet</h2>
      {listings === null ? <p role="status" className="text-sm text-ink-2">The planned markets could not be read. Reload the page in a minute.</p> : (
        <>
          <p className="max-w-reading text-sm text-ink-2">Planned markets with fixed rules. You can ask for one to be opened. Until then nobody can trade it.</p>
          <ul className="overflow-hidden rounded-xl border border-rule bg-panel">
            {listings.map((l) => (
              <li key={l.marketId} className="border-b border-rule last:border-b-0">
                <Link href={networkPath(`/market/${l.marketId}`, 'mainnet')} prefetch={false}
                  className="flex flex-col gap-1 px-4 py-3 transition-colors hover:bg-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cta sm:flex-row sm:items-center sm:justify-between sm:gap-6">
                  <span className="min-w-0 text-sm font-medium text-ink">{l.question}</span>
                  <span className="shrink-0 text-xs text-ink-2">Closes {formatDateTime(l.closeTime * 1000)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
