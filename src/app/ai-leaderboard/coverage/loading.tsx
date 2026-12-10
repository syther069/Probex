import SignalLayout from '@/components/signals/SignalLayout';

export default function SignalCoverageLoading() {
  return <SignalLayout><p role="status" className="text-sm text-ink-2">Loading signal coverage…</p></SignalLayout>;
}
