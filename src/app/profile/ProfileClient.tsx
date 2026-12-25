'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useConnection } from 'wagmi';
import type { Address } from 'viem';
import toast from 'react-hot-toast';
import PageContainer from '@/components/layout/PageContainer';
import PageHeader from '@/components/layout/PageHeader';
import ProfileCard from '@/components/profile/ProfileCard';
import ProfileEditor from '@/components/profile/ProfileEditor';
import ProfileIdentity from '@/components/profile/ProfileIdentity';
import ProfileRecord, { RecordSkeleton } from '@/components/profile/ProfileRecord';
import VisibilitySwitches from '@/components/profile/VisibilitySwitches';
import { useProfileSignIn } from '@/components/profile/useProfileSignIn';
import Button from '@/components/ui/Button';
import CopyButton from '@/components/ui/CopyButton';
import Skeleton from '@/components/ui/Skeleton';
import ThemeToggle from '@/components/ui/ThemeToggle';
import { usdcUnit } from '@/components/ui/format';
import { Globe, Pencil, Wallet } from '@/components/ui/icons';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import ConnectWalletButton from '@/components/wallet/ConnectWalletButton';
import { useArcUsdcBalance } from '@/hooks/useArcUsdcBalance';
import { useOwnProfile } from '@/hooks/useOwnProfile';
import { usePortfolio, useTradingAddress } from '@/hooks/usePortfolio';
import { useProbexAccount } from '@/lib/account/useProbexAccount';
import { draftOf } from '@/lib/profile-rules';
import { ProfileSkeleton } from './ProfileSkeleton';

const SUB = 'Who you are on Probex, what others can see, and your trading record.';

export default function ProfileClient() {
  const { address, usingAccount } = useTradingAddress();
  const { status } = useConnection();
  // The wallet is restored right after the first paint. Waiting one tick keeps "Connect" from flashing up for a connected user.
  const [ready, setReady] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setReady(true), 0); return () => clearTimeout(timer); }, []);

  // A new wallet starts a new page: no open form, text or answer of the last one is left.
  if (address) return <OwnProfile key={address.toLowerCase()} address={address as Address} usingAccount={usingAccount} />;
  if (!ready || status === 'reconnecting') return <ProfileSkeleton />;
  return (
    <PageContainer className="pt-8 pb-24 md:pb-16">
      <PageHeader title="Profile" sub={SUB} />
      <div className="mx-auto mt-4 flex w-full max-w-[520px] flex-col items-center rounded-2xl border border-rule/80 bg-panel px-6 py-12 text-center shadow-card dark:shadow-none sm:px-10 sm:py-14">
        <span className="inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-select text-ink"><Wallet size={24} /></span>
        <h2 className="mt-6 text-[24px] font-semibold leading-tight tracking-[-0.03em] text-ink">Connect to see your profile</h2>
        <p className="mx-auto mt-2.5 max-w-[40ch] text-[15px] leading-relaxed text-ink-2">Your name, bio and trading record live here.</p>
        <div className="mt-7"><ConnectWalletButton /></div>
        <p className="mx-auto mt-3.5 max-w-[36ch] text-[13px] leading-relaxed text-ink-3">Connecting and signing in are free. Nothing is sent or spent.</p>
      </div>
    </PageContainer>
  );
}

const Note = ({ children }: { children: React.ReactNode }) => <p role="status" className="mt-5 border-t border-rule pt-4 text-sm leading-relaxed text-ink-2">{children}</p>;

function OwnProfile({ address, usingAccount }: { address: Address; usingAccount: boolean }) {
  const { query, save, show } = useOwnProfile(address);
  const account = useProbexAccount();
  const signInWallet = useProfileSignIn();
  const [signingIn, setSigningIn] = useState(false);
  const [editing, setEditing] = useState(false);

  const state = query.data;
  const signedIn = state?.status === 'signed-in' ? state : null;
  const profile = signedIn?.profile ?? null;
  const old = signedIn?.old ?? null;
  const shown = profile ?? (old && { username: old.username || null, bio: old.bio, avatarUrl: old.avatarUrl || null, xHandle: null, discordName: null, email: null });
  const visibility = show.isPending ? show.variables : profile?.visibility;
  const isPublic = profile !== null && Object.values(profile.visibility).some(Boolean);

  const signIn = async () => {
    setSigningIn(true);
    const result = usingAccount ? await account.ensureSession().catch(() => 'failed' as const) : await signInWallet(address);
    setSigningIn(false);
    if (result === 'failed') toast.error('Signing in did not work. Try again.');
    else if (result === 'ok' && usingAccount) void query.refetch();
  };

  return (
    <PageContainer className="pt-8 pb-24 md:pb-16">
      <PageHeader
        title="Profile" sub={SUB}
        actions={isPublic ? <Button variant="secondary" href={`/profile/${address}`} icon={<Globe size={16} />}>Open my public page</Button> : undefined}
      />
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-6">
          <ProfileCard className="min-h-[196px]">
            <ProfileIdentity
              address={address} username={shown?.username ?? null} bio={shown?.bio ?? ''} avatarUrl={shown?.avatarUrl ?? null}
              xHandle={shown?.xHandle ?? null} discordName={shown?.discordName ?? null} email={shown?.email}
              action={signedIn?.canSave && (
                <Button variant={profile ? 'secondary' : 'primary'} size="sm" icon={<Pencil size={14} />} onClick={() => setEditing(true)}>{profile ? 'Edit profile' : 'Create profile'}</Button>
              )}
            >
              <div className="mt-3 flex min-w-0 items-center gap-1.5">
                <span className="min-w-0 truncate font-mono text-xs text-ink-2" title={address}>{address}</span>
                <CopyButton value={address} label="address" />
              </div>
              {query.isPending && <div className="mt-5 space-y-2 border-t border-rule pt-4" role="status" aria-label="Loading your profile"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-4 w-1/2" /></div>}
              {query.isError && <Note>Your profile could not be loaded. <button type="button" onClick={() => void query.refetch()} className="font-medium text-ink underline underline-offset-2">Try again</button></Note>}
              {state?.status === 'off' && <Note>Profiles cannot be edited yet. Everything else on Probex works as usual.</Note>}
              {signedIn && !signedIn.canSave && <Note>Profiles cannot be saved right now. Everything else on Probex works as usual.</Note>}
              {signedIn?.canSave && !profile && <Note>{old ? 'This is your profile from the first version of Probex. Create your new profile once to keep it, change it and choose what others see.' : 'Add a name, a photo, a bio and your X, Discord and email. It is private unless you choose to show it.'}</Note>}
              {state?.status === 'signed-out' && (
                <div className="mt-5 border-t border-rule pt-4">
                  <p className="text-sm font-medium text-ink">Sign in to edit your profile</p>
                  <p className="mt-1 max-w-reading text-sm leading-relaxed text-ink-2">One free signature proves this {usingAccount ? 'account' : 'wallet'} is yours, so nobody else can change your profile. It is not a transaction and costs no gas. After that you can save as often as you like for 30 days without being asked again. You can browse and trade without it.</p>
                  <Button className="mt-4" onClick={() => void signIn()} disabled={signingIn} loading={signingIn}>{signingIn ? 'Waiting for your signature' : 'Sign in for free'}</Button>
                </div>
              )}
            </ProfileIdentity>
          </ProfileCard>

          {visibility && (
            <ProfileCard title="What others see" note={isPublic ? 'Only the parts you switched on are on your public page.' : 'Your profile is private.'}>
              <VisibilitySwitches value={visibility} onChange={(next) => show.mutate(next, { onError: (error) => toast.error(error.message) })} />
            </ProfileCard>
          )}
        </div>

        <div className="min-w-0 space-y-6">
          <FundsCard address={address} usingAccount={usingAccount} />
          <ProfileCard title="Preferences">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-ink">Theme</p>
                <p className="text-[13px] text-ink-3">Light, dark, or follow your device.</p>
              </div>
              <ThemeToggle />
            </div>
          </ProfileCard>
        </div>
      </div>

      <OwnRecord address={address} />

      {editing && signedIn && (
        <ProfileEditor
          address={address} start={draftOf(shown ?? {})} creating={!profile} save={save} onClose={() => setEditing(false)} onSignIn={() => void signIn()}
        />
      )}
    </PageContainer>
  );
}

/** Spendable USDC, read from Arc. */
function FundsCard({ address, usingAccount }: { address: string; usingAccount: boolean }) {
  const { testnet } = useTradeNetwork();
  const { display, refetch } = useArcUsdcBalance(address);
  return (
    <ProfileCard title="Funds" action={<button type="button" onClick={() => void refetch()} className="text-[13px] font-medium text-ink-3 underline underline-offset-4 transition-colors hover:text-ink">Refresh</button>}>
      <div className="flex items-center justify-between gap-4 rounded-xl border border-rule bg-page/50 px-4 py-3">
        <span className="text-sm font-medium text-ink-2">{usdcUnit(testnet)} in your {usingAccount ? 'Probex account' : 'wallet'}</span>
        <span className="font-mono text-[17px] font-semibold tracking-[-0.02em] text-ink num">{display ?? '—'}</span>
      </div>
      {testnet && <p className="mt-2 text-[13px] text-ink-3">Test USDC on Arc Testnet has no real value.</p>}
    </ProfileCard>
  );
}

/** The same data as the Portfolio page, so the two always agree. Read again when the user comes back to the tab. */
function OwnRecord({ address }: { address: string }) {
  const { data, error, isPending, refetch } = usePortfolio(address);
  if (isPending) return <RecordSkeleton />;
  if (!data) {
    return (
      <p role="alert" className="mt-8 rounded-2xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-ink">
        {error?.message} <button type="button" onClick={() => void refetch()} className="font-medium underline underline-offset-2">Try again</button>
      </p>
    );
  }
  if (!data.enabled) return null;
  const claims = data.positions.filter((p) => p.claim !== null).length;
  return (
    <ProfileRecord
      record={{ positions: data.positions, history: data.history ?? undefined }}
      action={<Link href="/portfolio" className="text-sm font-medium text-ink underline underline-offset-4 hover:no-underline">{claims > 0 ? `${claims} ready to claim in your Portfolio` : 'Open Portfolio'}</Link>}
    />
  );
}
