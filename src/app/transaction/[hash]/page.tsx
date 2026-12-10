import Link from 'next/link';
import PageContainer from '@/components/layout/PageContainer';
import Chip from '@/components/ui/Chip';
import { buttonClasses } from '@/components/ui/Button';
import { ARCSIGNAL_ADDRESS, publicClient, arcChain } from '@/lib/contracts';

export const dynamic = 'force-dynamic';

export default async function TransactionPage({
  params,
}: {
  params: Promise<{ hash: string }>;
}) {
  const { hash } = await params;
  const validHash = /^0x[a-fA-F0-9]{64}$/.test(hash);
  const receipt = validHash
    ? await publicClient.getTransactionReceipt({ hash: hash as `0x${string}` }).catch(() => null)
    : null;
  const isArcSignal = receipt?.to?.toLowerCase() === ARCSIGNAL_ADDRESS.toLowerCase();
  const successful = receipt?.status === 'success';

  return (
    <PageContainer width="reading" className="pt-10 pb-24 md:pb-16">
      <h1 className="text-[28px] font-semibold tracking-tight text-ink">Transaction receipt</h1>
      <p className="mt-1 text-sm text-ink-2">Read directly from the {arcChain.name} RPC.</p>

      {!validHash ? (
        <p role="alert" className="mt-6 rounded-xl border border-danger/40 bg-panel p-4 text-sm text-danger">This is not a valid transaction hash.</p>
      ) : !receipt ? (
        <p role="status" className="mt-6 rounded-xl border border-warning/40 bg-panel p-4 text-sm text-ink-2">
          The receipt is not available yet. Wait a few seconds and refresh.
        </p>
      ) : (
        <div className="mt-6 flex items-center gap-3 rounded-xl border border-rule bg-panel p-4">
          <Chip tone={successful && isArcSignal ? 'success' : successful ? 'warning' : 'danger'}>
            {successful ? 'Confirmed' : 'Reverted'}
          </Chip>
          <span className="text-sm text-ink">
            {successful && isArcSignal
              ? 'Confirmed on the Probex contract.'
              : successful
                ? 'Confirmed, but not sent to the Probex contract.'
                : 'The transaction reverted on chain.'}
          </span>
        </div>
      )}

      <details className="group mt-4 rounded-xl border border-rule bg-panel">
        <summary className="cursor-pointer list-none px-4 py-3 text-sm font-medium text-ink marker:hidden">Technical details</summary>
        <dl className="grid gap-4 border-t border-rule p-4 text-sm sm:grid-cols-2">
          <div className="sm:col-span-2"><dt className="text-ink-2">Hash</dt><dd className="mt-1 break-all font-mono text-xs text-ink">{hash}</dd></div>
          <div><dt className="text-ink-2">Network</dt><dd className="mt-1 font-mono text-ink">{arcChain.name} · {arcChain.id}</dd></div>
          {receipt && <div><dt className="text-ink-2">Block</dt><dd className="mt-1 font-mono text-ink">{receipt.blockNumber.toString()}</dd></div>}
          {receipt && <div><dt className="text-ink-2">Status</dt><dd className="mt-1 font-mono text-ink">{receipt.status}</dd></div>}
          {receipt && <div><dt className="text-ink-2">Contract</dt><dd className="mt-1 text-ink">{isArcSignal ? 'Probex contract' : 'Another address'}</dd></div>}
        </dl>
      </details>

      <div className="mt-6 flex flex-wrap gap-3">
        <Link href="/portfolio" className={buttonClasses('primary')}>Open portfolio</Link>
        <Link href={`/transaction/${hash}`} className={buttonClasses('secondary')}>Refresh receipt</Link>
      </div>
    </PageContainer>
  );
}
