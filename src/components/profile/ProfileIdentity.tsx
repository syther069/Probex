import type { ReactNode } from 'react';
import Identicon from '@/components/ui/Identicon';
import { cx } from '@/components/ui/cx';

export const shortAddress = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

export function ProfilePhoto({ address, avatarUrl, className }: { address: string; avatarUrl: string | null; className?: string }) {
  const size = cx('h-16 w-16 shrink-0 rounded-full sm:h-[72px] sm:w-[72px]', className);
  // Only the site's own image host gets this far (isAvatarUrl), and next/image has no remote hosts set up.
  /* eslint-disable-next-line @next/next/no-img-element */
  if (avatarUrl) return <img src={avatarUrl} alt="" width={72} height={72} className={cx(size, 'border border-rule object-cover')} />;
  return <span className={cx(size, 'inline-flex items-center justify-center overflow-hidden bg-select')}><Identicon address={address} className="h-10 w-10" /></span>;
}

function Detail({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
      <dt className="text-ink-3">{label}</dt>
      <dd className="min-w-0 break-all font-medium text-ink">{value}</dd>
      <dd className="text-xs text-ink-3">{note}</dd>
    </div>
  );
}

/** Who this is. Everything a user typed is written as plain text, never as a link. */
export default function ProfileIdentity({ address, username, bio, avatarUrl, xHandle, discordName, email, action, children }: {
  address: string; username: string | null; bio: string; avatarUrl: string | null; xHandle: string | null; discordName: string | null;
  /** Given only on the owner's own page. */
  email?: string | null;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <>
      <div className="flex items-start gap-4">
        <ProfilePhoto address={address} avatarUrl={avatarUrl} />
        <div className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className={cx('min-w-0 break-words text-[20px] font-semibold leading-tight tracking-[-0.02em] text-ink sm:text-[22px]', !username && 'font-mono')}>{username ?? shortAddress(address)}</h2>
            {username && <p className="mt-1.5 font-mono text-xs text-ink-2">{shortAddress(address)}</p>}
          </div>
          {action}
        </div>
      </div>
      {bio && <p className="mt-5 max-w-reading whitespace-pre-line break-words border-t border-rule pt-4 text-[15px] leading-relaxed text-ink">{bio}</p>}
      {(xHandle || discordName || email) && (
        <dl className="mt-4 space-y-1.5 border-t border-rule pt-4">
          {xHandle && <Detail label="X" value={`@${xHandle}`} note="Not verified" />}
          {discordName && <Detail label="Discord" value={discordName} note="Not verified" />}
          {email && <Detail label="Email" value={email} note="Only you see this" />}
        </dl>
      )}
      {children}
    </>
  );
}
