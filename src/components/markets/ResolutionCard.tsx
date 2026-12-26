import { Gavel } from 'lucide-react';
import InkLink from '@/components/ui/InkLink';
import { summarizeResolution } from '@/lib/market-insight';
import { formatDateTime } from '@/lib/format-time';

type Props = {
  isV2: boolean;
  settlementLive?: boolean;
  singleOperator?: boolean;
  arbiterMultisig?: boolean;
  category: string;
  question: string;
  closesAt: number;
  resolutionSource?: string | null;
  livenessSeconds?: number | null;
  voidAfterSeconds?: number | null;
  externalSource?: string | null;
  intentSource?: string | null;
  intentSourceUrl?: string | null;
};

/** "How this market ends" in plain language, shown before the user trades. */
export function ResolutionCard(props: Props) {
  const s = summarizeResolution(props);
  const rows: Array<[string, string]> = [
    ['The question', props.question],
    ['Closes', formatDateTime(props.closesAt * 1000)],
    ['Who decides', s.who],
    ['Where the answer comes from', s.source],
    ['Delay before final', s.disputeWindow],
    ['If it can’t be settled', s.ifUnclear],
  ];
  return (
    <section aria-labelledby="resolution-card-title" className="rounded-xl border border-rule bg-panel p-5 lg:p-6 space-y-4">
      <h2 id="resolution-card-title" className="flex items-center gap-2 text-base font-bold text-ink">
        <Gavel size={16} className="text-ink" /> How this market ends
      </h2>
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        {rows.map(([label, value]) => (
          <div key={label} className={label === 'The question' ? 'sm:col-span-2' : ''}>
            <dt className="text-xs text-ink-2">{label}</dt>
            <dd className="mt-0.5 text-ink break-words">
              {label === 'Where the answer comes from' && props.intentSource && props.intentSourceUrl
                ? <a href={props.intentSourceUrl} target="_blank" rel="noopener noreferrer nofollow" className="underline decoration-rule underline-offset-2 hover:text-ink">{value}</a>
                : value}
            </dd>
          </div>
        ))}
      </dl>
      <p className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">{s.trustNote}</p>
      <p className="text-xs text-ink-2"><InkLink href="/docs/market-rules">How market rules work</InkLink></p>
    </section>
  );
}
