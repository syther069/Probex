import type { ReactNode } from 'react';
import Chip from '@/components/ui/Chip';

export default function StatusCard({ title, healthy, value, detail, icon }: { title: string; healthy: boolean; value: string; detail: string; icon: ReactNode }) {
  return (
    <section className="rounded-xl border border-rule bg-panel p-5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-ink">{icon}<h2 className="text-sm font-medium">{title}</h2></div>
        <Chip tone={healthy ? 'success' : 'warning'}>{healthy ? 'Healthy' : 'Check'}</Chip>
      </div>
      <p className="mt-4 font-mono text-xl font-semibold text-ink num">{value}</p>
      <p className="mt-2 text-xs leading-5 text-ink-2 break-words">{detail}</p>
    </section>
  );
}
