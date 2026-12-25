import type { ReactNode } from 'react';
import PageContainer from '@/components/layout/PageContainer';
import PageHeader from '@/components/layout/PageHeader';
import type { PublicProfile } from '@/lib/profile-public';
import ProfileCard from './ProfileCard';
import ProfileIdentity from './ProfileIdentity';

/**
 * The page anybody can open. With no profile it says the same for a private one and one that was never made, and shows nothing
 * but a short address.
 */
export default function PublicProfileView({ address, profile, record }: { address: string; profile: PublicProfile | null; record: ReactNode }) {
  const { about, links } = profile ?? {};
  return (
    <PageContainer className="pt-8 pb-24 md:pb-16">
      <PageHeader title="Public profile" sub={profile ? 'What this person chose to show on Probex.' : undefined} />
      <ProfileCard>
        <ProfileIdentity
          address={address} username={about?.username ?? null} bio={about?.bio ?? ''} avatarUrl={about?.avatarUrl ?? null}
          xHandle={links?.xHandle ?? null} discordName={links?.discordName ?? null}
        >
          {!profile && <p className="mt-5 border-t border-rule pt-4 text-sm text-ink-2">Nothing here is shared. This profile is private or has not been created.</p>}
        </ProfileIdentity>
      </ProfileCard>
      {record}
    </PageContainer>
  );
}
