import { Suspense } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { isAddress } from 'viem';
import { MarketNetwork } from '@/components/network/TradeNetwork';
import ProfileRecord, { RecordSkeleton } from '@/components/profile/ProfileRecord';
import PublicProfileView from '@/components/profile/PublicProfileView';
import { marketScope, type MarketScope } from '@/lib/market-scope';
import { loadPublicProfile, loadPublicRecord, type PublicProfile } from '@/lib/profile-public';
import { getRequestNetwork } from '@/lib/request-network';

/** Made for every request, so a part that is switched off is gone at once. */
export const dynamic = 'force-dynamic';

/** The same for every address, so it says nothing about who has a profile. Search engines keep copies, so they are kept out. */
export const metadata: Metadata = { title: 'Public profile | Probex', robots: { index: false, follow: false } };

export default async function PublicProfilePage({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  if (!isAddress(address)) notFound();
  const scope = marketScope(await getRequestNetwork());
  // In prelaunch NetworkGate shows the prelaunch panel.
  if (scope.version === 'exchange' || (scope.version === 'v3' && !scope.live)) return null;
  const profile = await loadPublicProfile(address);
  return (
    <MarketNetwork id={scope.network}>
      <PublicProfileView
        address={address} profile={profile}
        record={profile && (profile.positions || profile.history)
          ? <Suspense fallback={<RecordSkeleton />}><PublicRecordSection scope={scope} address={address} show={profile} /></Suspense> : null}
      />
    </MarketNetwork>
  );
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

async function PublicRecordSection({ scope, address, show }: { scope: MarketScope; address: string; show: Pick<PublicProfile, 'positions' | 'history'> }) {
  const record = await loadPublicRecord(scope, address, show);
  if (record === 'unavailable') return <p role="status" className="mt-8 text-sm text-ink-2">The trading record could not be read just now. Try again in a moment.</p>;
  return record && <ProfileRecord record={record} renderedAt={nowSeconds()} />;
}
